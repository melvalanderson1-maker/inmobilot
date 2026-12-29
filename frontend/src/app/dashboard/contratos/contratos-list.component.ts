import { CommonModule } from '@angular/common';
import { Component, HostListener, OnDestroy, OnInit, computed, effect, signal, untracked } from '@angular/core';
import { Subscription } from 'rxjs';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { Pagina, PaginadorComponent } from '../../shared/paginador/paginador.component';

import { ApiService } from '../../core/services/api.service';
import { ContratoService, RegenerarCronogramaResultado } from '../../core/services/contrato.service';
import { SocketService } from '../../core/services/socket.service';
import { AuthService } from '../../core/services/auth.service';
import { VentaService } from '../../core/services/venta.service';
import { CobranzaService } from '../../core/services/cobranza.service';
import { PagoService } from '../../core/services/pago.service';
import { ToastService } from '../../core/services/toast.service';
import { ActivatedRoute, Router } from '@angular/router';
import { comprimirImagen } from '../../core/utils/comprimir-imagen';
import {
  Proyecto,
  Lote,
  Contrato,
  ContratoCreate,
  ContratoClienteInfo,
  CronogramaCuota,
  Pago,
  PagoCreate,
  CotizacionAmortizacion,
  CotizacionCancelacion,
  FormaPago,
  Venta,
  DocumentoUbicacion,
} from '../../core/models';

interface FacetasContratos {
  todas: number;
  anulados: number;
  minuta: number;
  preparatorio: number;
  fases: Record<string, number>;
  ejecutivos: { id: number; nombre: string; total: number }[];
}
interface RespuestaContratos extends Pagina<Contrato> {
  facetas: FacetasContratos;
}

interface ResumenContrato {
  totalPagado: number;
  saldoPendiente: number;
  cuotasPagadas: number;
  cuotasPendientes: number;
  cuotasVencidas: number;
  interesTotal: number;
  proximaFecha: string | null;
}

/** Pago del historial con horas, responsables y comprobante emitido por Facturación */
type PagoHistorial = Pago & {
  created_at?: string | null;
  registrado_por?: number | null;
  registrado_por_nombre?: string | null;
  validado_por_nombre?: string | null;
  validado_at?: string | null;
  facturado_por_nombre?: string | null;
  facturado_at?: string | null;
  corregido_por_nombre?: string | null;
  voucher_corregido_por_nombre?: string | null;
  voucher_corregido_at?: string | null;
  voucher_corregido_motivo?: string | null;
  factura_tipo?: string | null;
  factura_numero?: string | null;
  factura_url?: string | null;
};

/** Una fila del cronograma ya calculada: capital, amortización e intereses */
interface FilaCrono {
  c: CronogramaCuota;
  paga: boolean;
  capital: number;
  amortizacion: number;
  acumulado: number;
  cuota: number;
  interesMensual: number;
  pagado?: number;
  cuotaOriginal?: number;
}

@Component({
  selector: 'app-contratos-list',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginadorComponent],
  templateUrl: './contratos-list.component.html',
  styleUrl: './contratos-list.component.css',
})
export class ContratosListComponent implements OnInit, OnDestroy {
  proyectos = signal<Proyecto[]>([]);
  idProyectoSeleccionado: number | null = null;

  /** Solo la página actual */
  contratos = signal<Contrato[]>([]);
  total = signal(0);
  pagina = signal(1);
  porPagina = signal(20);
  refrescando = signal(false);
  facetas = signal<FacetasContratos>({ todas: 0, anulados: 0, minuta: 0, preparatorio: 0, fases: {}, ejecutivos: [] });
  totalProyecto = computed(() => this.facetas().todas);
  lotesLibres = signal<Lote[]>([]);
  cargando = signal(false);

  private reqContratos?: Subscription;
  private timerFiltros: any;
  private timerSilencioso: any;
  private ultimaCarga = 0;
  private efectoInicial = true;

  /** Cualquier cambio de búsqueda o filtro recarga desde la página 1 (con espera de 300 ms) */
  private readonly recargarAlFiltrar = effect(() => {
    this.busqueda();
    this.faseFiltro();
    this.formaFiltro();
    this.soloAnulados();
    this.ejecutivoFiltro();
    untracked(() => {
      if (this.efectoInicial) {
        this.efectoInicial = false;
        return;
      }
      clearTimeout(this.timerFiltros);
      this.timerFiltros = setTimeout(() => {
        this.pagina.set(1);
        this.pedirContratos(false);
      }, 300);
    });
  });

    // ---- Filtro por fase documental ----
  faseFiltro = signal<string>('todas');
  readonly fases = [
    { clave: 'todas', etiqueta: 'Todos' },
    { clave: 'iniciada', etiqueta: 'Iniciada' },
    { clave: 'documento_generado', etiqueta: 'Doc. generado' },
    { clave: 'documento_firmado', etiqueta: 'Firmado' },
    { clave: 'escriturada', etiqueta: 'Escriturada' },
    { clave: 'titulada', etiqueta: 'Titulada' },
    { clave: 'finalizada', etiqueta: 'Finalizada' },
  ];

  // ---- Filtro por tipo de documento base (contado = Minuta, crédito = Contrato preparatorio) ----
  formaFiltro = signal<'todas' | 'contado' | 'credito'>('todas');

  // ---- Ver los contratos anulados (por defecto se muestran solo los vigentes y cancelados) ----
  soloAnulados = signal(false);

  verTodos(): void {
    this.soloAnulados.set(false);
    this.formaFiltro.set('todas');
  }

  verForma(f: 'contado' | 'credito'): void {
    this.soloAnulados.set(false);
    this.formaFiltro.set(f);
  }

  verAnulados(): void {
    this.soloAnulados.set(!this.soloAnulados());
    this.formaFiltro.set('todas');
  }

  // ---- Filtro por ejecutivo (quién registró el contrato) ----
  ejecutivoFiltro = signal<number | 'todos'>('todos');

  /** KPI por ejecutivo: lo calcula el servidor sobre todo el proyecto */
  ejecutivosKpi = computed(() => this.facetas().ejecutivos);

  // ---- Búsqueda ----
  busqueda = signal('');

  /** Quita tildes y mayúsculas para buscar sin complicaciones */
  private normalizar(t: unknown): string {
    return String(t ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  get hayFiltros(): boolean {
    return (
      !!this.busqueda().trim() ||
      this.faseFiltro() !== 'todas' ||
      this.formaFiltro() !== 'todas' ||
      this.soloAnulados() ||
      this.ejecutivoFiltro() !== 'todos'
    );
  }

  limpiarBusqueda(): void {
    this.busqueda.set('');
  }

  limpiarFiltros(): void {
    this.busqueda.set('');
    this.faseFiltro.set('todas');
    this.formaFiltro.set('todas');
    this.soloAnulados.set(false);
    this.ejecutivoFiltro.set('todos');
  }
  /** El servidor ya filtró: aquí solo está la página actual */
  contratosFiltrados = computed(() => this.contratos());

  kpis = computed(() => ({
    anulados: this.facetas().anulados,
    total: this.facetas().todas,
    minuta: this.facetas().minuta,
    preparatorio: this.facetas().preparatorio,
  }));

  conteoFases = computed<Record<string, number | undefined>>(() => ({
    todas: this.facetas().todas,
    ...this.facetas().fases,
  }));

  // ---- Drawer de detalle ----
  drawerAbierto = signal(false);
  contratoDrawer = signal<Contrato | null>(null);
  cronogramaPorContrato = signal<Partial<Record<number, CronogramaCuota[]>>>({});
  pagosPorContrato = signal<Partial<Record<number, PagoHistorial[]>>>({});
  cargandoCronograma = signal<number | null>(null);
  detalleMensual = signal<Record<number, boolean>>({});
  ventaPorContrato = signal<Partial<Record<number, Venta | null>>>({});
  procesandoCobranza = signal(false);
  private idAbrirPendiente: number | null = null;
  private volverACobranza = false;

  modalComprobanteAbierto = signal(false);
  comprobanteUrlActual = signal<string | null>(null);
  urlComprobanteSegura = computed<SafeResourceUrl | null>(() => {
    const u = this.comprobanteUrlActual();
    return u ? this.sanitizer.bypassSecurityTrustResourceUrl(u) : null;
  });

  // ---- Modal nuevo contrato ----
  modalAbierto = signal(false);
  guardando = signal(false);
  error = signal<string | null>(null);

  numeroContrato = '';
  idLote: number | null = null;
  fechaContrato = new Date().toISOString().slice(0, 10);
  formaPago: FormaPago = 'contado';
  frecuenciaCuota: 'mensual' | 'anual' = 'mensual';
  precioTotal: number | null = null;
  inicialAbonado = 0;
  fechaAbono = '';
  numeroCuotas: number | null = null;
  tieneInteres = false;
  tem: number | null = null;
  fechaInicioInteres = '';
  tipoContrato = '';
  observaciones = '';

  tipoDocumento = 'DNI';
  numeroDocumento = '';
  nombresCliente = '';
  apellidosCliente = '';
  correoCliente = '';
  telefonoCliente = '';
  direccionCliente = '';

  // ---- Modal registrar pago ----
  modalPagoAbierto = signal(false);
  guardandoPago = signal(false);
  errorPago = signal<string | null>(null);
  contratoPagoId: number | null = null;
  cuotaSeleccionada: CronogramaCuota | null = null;
  montoPago: number | null = null;
  fechaPago = new Date().toISOString().slice(0, 10);
  metodoPago = 'efectivo';
  numeroOperacion = '';
  observacionPago = '';
  archivoComprobante: File | null = null;

  get saldoFinanciado(): number {
    const precio = this.precioTotal ?? 0;
    const inicial = this.inicialAbonado ?? 0;
    return Math.max(precio - inicial, 0);
  }

  get plazoTotalMeses(): number {
    const cuotas = this.numeroCuotas ?? 0;
    return this.frecuenciaCuota === 'anual' ? cuotas * 12 : cuotas;
  }

  constructor(
    private api: ApiService,
    private contratoService: ContratoService,
    private socket: SocketService,
    private auth: AuthService,
    private ventaService: VentaService,
    private cobranzaService: CobranzaService,
    private pagoService: PagoService,
    private toastService: ToastService,
    private route: ActivatedRoute,
    private sanitizer: DomSanitizer,
    private router: Router
  ) {}

  get puedeGestionarCobranza(): boolean {
    return this.auth.puede('gestionar_cobranza');
  }

  ngOnInit(): void {
    this.auth.refrescar(); // trae los permisos al día cada vez que se abre esta pantalla
    const abrir = Number(this.route.snapshot.queryParamMap.get('abrir'));
    this.idAbrirPendiente = abrir || null;
    this.volverACobranza = this.route.snapshot.queryParamMap.get('origen') === 'cobranza';

    this.api.get<Proyecto[]>('/proyectos').subscribe((proyectos) => {
      this.proyectos.set(proyectos);
      if (proyectos.length > 0) {
        this.idProyectoSeleccionado = proyectos[0].id;
        this.cambiarProyecto();
      }
    });

    this.socket.conectar();
    this.suscripcionSocket = this.socket.onEvento.subscribe((evento) => {

      if (evento.evento === 'socket:conectado' && this.ultimaCarga > 0 && Date.now() - this.ultimaCarga > 3000) {
        this.cargarContratos(true);
      }
      // Caja valida, rechaza o registra un pago: refresca el drawer y la lista al instante
      if (evento.evento === 'pago:actualizado') {
        const idContrato = (evento.data as any)?.id_contrato;
        this.cargarContratos(true);
        if (idContrato && this.contratoDrawer()?.id === idContrato) {
          this.cargarCronograma(idContrato);
        }
      }
      if (evento.evento === 'contrato:nuevo') {
        const contrato = evento.data as Contrato;
        if (contrato && contrato.id_proyecto === this.idProyectoSeleccionado) {
          this.cargarContratos(true);
          this.cargarLotesLibres();
        }
      }
      if (evento.evento === 'contrato:pago_registrado') {
        const idContrato = (evento.data as any)?.id_contrato;
        this.cargarContratos(true);
        if (idContrato && this.contratoDrawer()?.id === idContrato) {
          this.cargarCronograma(idContrato);
          this.cargarVenta(idContrato);
        }
      }
      if (evento.evento === 'venta:nueva' || evento.evento === 'venta:actualizada') {
        this.cargarContratos(true); // refresca conteos y burbujas en vivo
        const abierto = this.contratoDrawer();
        if (abierto) this.cargarVenta(abierto.id);
      }
    });
  }

  ngOnDestroy(): void {
    this.suscripcionSocket?.unsubscribe();
    clearTimeout(this.timerSilencioso);
    clearTimeout(this.timerAmort);
    clearTimeout(this.timerFiltros);
    this.reqContratos?.unsubscribe();
    clearTimeout(this.timerCancel);
    clearTimeout(this.timerRegen);
    this.socket.desconectar();
  }

  cambiarProyecto(): void {
    if (!this.idProyectoSeleccionado) return;
    this.cargarContratos();
    this.cargarLotesLibres();
  }

  /** Recarga la lista. Si no es silenciosa, vuelve a la página 1 (cambio de proyecto, contrato nuevo) */
  cargarContratos(silencioso = false): void {
    if (!this.idProyectoSeleccionado) return;
    if (silencioso) {
      // Junta ráfagas de eventos del socket en una sola petición
      clearTimeout(this.timerSilencioso);
      this.timerSilencioso = setTimeout(() => this.pedirContratos(true), 250);
      return;
    }
    this.pagina.set(1);
    this.pedirContratos(false);
  }


  irAPagina(n: number): void {
    this.pagina.set(n);
    this.pedirContratos(false);
  }

  cambiarTamano(n: number): void {
    this.porPagina.set(n);
    this.pagina.set(1);
    this.pedirContratos(false);
  }

  private pedirContratos(silencioso: boolean): void {
    if (!this.idProyectoSeleccionado) return;
    if (!silencioso) {
      if (this.contratos().length === 0) this.cargando.set(true);
      else this.refrescando.set(true);
    }

    const params: Record<string, string | number> = {
      id_proyecto: this.idProyectoSeleccionado,
      pagina: this.pagina(),
      por_pagina: this.porPagina(),
      fase: this.faseFiltro(),
      forma: this.formaFiltro(),
      estado: this.soloAnulados() ? 'anulados' : 'vivos',
    };
    const q = this.busqueda().trim();
    if (q) params['q'] = q;
    const ej = this.ejecutivoFiltro();
    if (ej !== 'todos') params['id_ejecutivo'] = ej;

    this.reqContratos?.unsubscribe();
    this.reqContratos = this.api.get<RespuestaContratos>('/contratos/paginado', params).subscribe({
      next: (res) => {
        this.ultimaCarga = Date.now();
        this.contratos.set(res.items);
        this.total.set(res.total);
        this.facetas.set(res.facetas);
        if (res.pagina !== this.pagina()) this.pagina.set(res.pagina);
        this.cargando.set(false);
        this.refrescando.set(false);

        // Drawer abierto: se mantiene al día aunque el contrato no esté en esta página
        const abierto = this.contratoDrawer();
        if (abierto) {
          const actualizado = res.items.find((c) => c.id === abierto.id);
          if (actualizado) this.contratoDrawer.set(actualizado);
          else this.api.get<Contrato>(`/contratos/${abierto.id}`).subscribe((c) => this.contratoDrawer.set(c));
        }

        // Venía desde otra pantalla pidiendo abrir un contrato concreto
        if (this.idAbrirPendiente) {
          const id = this.idAbrirPendiente;
          this.idAbrirPendiente = null;
          const buscado = res.items.find((c) => c.id === id);
          if (buscado) this.abrirDrawer(buscado);
          else this.api.get<Contrato>(`/contratos/${id}`).subscribe({ next: (c) => this.abrirDrawer(c) });
        }
      },
      error: () => {
        this.cargando.set(false);
        this.refrescando.set(false);
      },
    });
  }

  cargarLotesLibres(): void {
    if (!this.idProyectoSeleccionado) return;
    this.api.get<Lote[]>('/lotes', { id_proyecto: this.idProyectoSeleccionado }).subscribe((lotes) => {
      this.lotesLibres.set(lotes.filter((l) => l.estado === 'libre'));
    });
  }

  // ---- Drawer ----

  abrirDrawer(contrato: Contrato): void {
    this.contratoDrawer.set(contrato);
    this.drawerAbierto.set(true);
    if (!this.cronogramaPorContrato()[contrato.id]) {
      this.cargarCronograma(contrato.id);
    }
    this.cargarVenta(contrato.id);
  }

  cargarVenta(idContrato: number): void {
    this.ventaService.ventaDeContrato(idContrato).subscribe({
      next: (r) => {
        if (!r.id_venta) {
          this.ventaPorContrato.update((a) => ({ ...a, [idContrato]: null }));
          return;
        }
        this.ventaService.obtener(r.id_venta).subscribe({
          next: (v) => this.ventaPorContrato.update((a) => ({ ...a, [idContrato]: v })),
          error: () => this.ventaPorContrato.update((a) => ({ ...a, [idContrato]: null })),
        });
      },
      error: () => this.ventaPorContrato.update((a) => ({ ...a, [idContrato]: null })),
    });
  }

  abrirVenta(idVenta: number): void {
    this.router.navigate(['/dashboard/contratos/venta', idVenta]);
  }

  recalcularCuotas(contrato: Contrato): void {
    if (!confirm('¿Recalcular las cuotas pendientes con el saldo actual?')) return;
    this.procesandoCobranza.set(true);
    this.cobranzaService.recalcular(contrato.id).subscribe({
      next: (r) => {
        this.procesandoCobranza.set(false);
        this.toastService.exito(r.mensaje);
        this.cargarCronograma(contrato.id);
      },
      error: (err) => {
        this.procesandoCobranza.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo recalcular');
      },
    });
  }

  cancelarContrato(contrato: Contrato): void {
    if (!confirm('¿Cancelar el contrato? Solo es posible si el cliente ya pagó todo el saldo.')) return;
    this.procesandoCobranza.set(true);
    this.cobranzaService.cancelar(contrato.id).subscribe({
      next: () => {
        this.procesandoCobranza.set(false);
        this.toastService.exito('Contrato cancelado');
        this.cargarContratos(true);
        this.cargarCronograma(contrato.id);
      },
      error: (err) => {
        this.procesandoCobranza.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo cancelar el contrato');
      },
    });
  }

  finalizarVenta(contrato: Contrato): void {
    const venta = this.ventaPorContrato()[contrato.id];
    if (!venta) return;
    if (!confirm('¿Finalizar la venta? Esta acción cierra el proceso de cobranza.')) return;
    this.procesandoCobranza.set(true);
    this.cobranzaService.finalizarVenta(venta.id).subscribe({
      next: () => {
        this.procesandoCobranza.set(false);
        this.toastService.exito('Venta finalizada');
        this.cargarVenta(contrato.id);
      },
      error: (err) => {
        this.procesandoCobranza.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo finalizar la venta');
      },
    });
  }

  cerrarDrawer(): void {
    this.drawerAbierto.set(false);
    if (this.volverACobranza) {
      this.router.navigate(['/dashboard/cobranza']);
    }
  }

  /** Acciones efectivas del usuario (rol + excepciones), las mismas que calcula el backend */
  private tieneAccion(clave: string): boolean {
    const acciones: string[] = (this.auth.usuario() as any)?.acciones ?? [];
    return acciones.includes(clave);
  }

  get puedeRegistrarPago(): boolean {
    return this.auth.puede('registrar_pago');
  }

  /** ¿Esa cuota ya tiene un pago esperando a Caja o Facturación? */
  pagoEnProceso(idContrato: number, idCuota: number): boolean {
    const cuota = (this.cronogramaPorContrato()[idContrato] ?? []).find((q) => q.id === idCuota);
    return (this.pagosPorContrato()[idContrato] ?? []).some(
      (p) =>
        (p.estado === 'pendiente_caja' || p.estado === 'pendiente_facturacion') &&
        (p.id_cuota === idCuota ||
          (!!cuota && !!p.cuota_desde && cuota.numero_cuota >= p.cuota_desde && cuota.numero_cuota <= (p.cuota_hasta ?? p.cuota_desde)))
    );
  }

  /** El historial guardaba el id interno de la cuota; aquí se muestra su N° en el cronograma. */
  numeroCuota(idContrato: number, idCuota?: number | null): string {
    if (!idCuota) return '—';
    const cuota = (this.cronogramaPorContrato()[idContrato] ?? []).find((q) => q.id === idCuota);
    return cuota ? String(cuota.numero_pago ?? cuota.numero_cuota) : '—';
  }

  /** N° que ve el cliente: en crédito anual el N° interno es el del mes (13, 25...) y aquí se muestra 1, 2, 3... */
  numeroPago(idContrato: number, numeroCuota: number): number {
    const fila = (this.cronogramaPorContrato()[idContrato] ?? []).find((q) => q.numero_cuota === numeroCuota);
    return fila?.numero_pago ?? numeroCuota;
  }
  conceptoPago(p: Pago): string {
    const ct = this.contratoDrawer()!;
    const idc = ct.id;
    const lista = this.pagosPorContrato()[idc] ?? [];

    // Contado con saldo: la primera es Inicial y las demás 1° pago, 2° pago...
    const contadoConSaldo = ct.forma_pago === 'contado' && this.toNum(ct.saldo_financiado) > 0;
    if (contadoConSaldo && ['contado', 'cuota', 'cuotas'].includes(p.tipo ?? '')) {
      const orden = lista.filter((x) => x.estado !== 'anulado' && x.id <= p.id).length || 1;
      return p.tipo === 'contado' && orden === 1 ? 'Inicial' : `${Math.max(orden - 1, 1)}° pago`;
    }

    if (p.tipo === 'inicial') return 'Inicial';
    if (p.tipo === 'contado') return 'Pago al contado';
    if (p.tipo === 'cancelacion') {
      if (!p.cuota_desde) return 'Cancelación de crédito';
      const d = this.numeroPago(idc, p.cuota_desde);
      const h = this.numeroPago(idc, p.cuota_hasta ?? p.cuota_desde);
      return `${h !== d ? `Cuotas ${d} a ${h}` : `Cuota ${d}`} + Cancelación de crédito`;
    }
    if (p.tipo === 'amortizacion') {
      const base = p.modalidad === 'amortizar_plazo' ? 'Amortización · reduce plazo' : 'Amortización · baja cuota';
      if (!p.cuota_desde) return base;
      const d = this.numeroPago(idc, p.cuota_desde);
      const h = this.numeroPago(idc, p.cuota_hasta ?? p.cuota_desde);
      return `${h !== d ? `Cuotas ${d} a ${h}` : `Cuota ${d}`} + ${base}`;
    }
    if (p.cuota_desde) {
      const d = this.numeroPago(idc, p.cuota_desde);
      const h = this.numeroPago(idc, p.cuota_hasta ?? p.cuota_desde);
      return h !== d ? `Cuotas ${d} a ${h}` : `Cuota ${d}`;
    }
    if (p.id_cuota) return this.numeroCuota(idc, p.id_cuota);
    return '—';
  }


  nombreDoc(d: { tipo?: string | null; numero: string }): string {
    const mapa: Record<string, string> = {
      boleta: 'Boleta',
      factura: 'Factura',
      recibo: 'Recibo',
      nota_credito: 'Nota de crédito',
    };
    return `${mapa[d.tipo ?? ''] ?? (d.tipo ?? '')} ${d.numero}`.trim();
  }

  etiquetaPago(estado: string): string {
    const mapa: Record<string, string> = {
      pendiente_caja: 'En Caja',
      pendiente_facturacion: 'En Facturación',
      validado: 'Aplicado',
      rechazado: 'Rechazado',
      anulado: 'Anulado',
    };
    return mapa[estado] ?? estado;
  }

  cargarCronograma(idContrato: number): void {
    this.cargandoCronograma.set(idContrato);
    this.contratoService.cronograma(idContrato).subscribe({
      next: (cuotas) => {
        this.cronogramaPorContrato.update((actual) => ({ ...actual, [idContrato]: cuotas }));
        this.cargandoCronograma.set(null);
      },
      error: () => this.cargandoCronograma.set(null),
    });

    this.api.get<PagoHistorial[]>(`/pagos/contrato/${idContrato}/historial`).subscribe({
      next: (pagos) => {
        this.pagosPorContrato.update((actual) => ({ ...actual, [idContrato]: pagos }));
      },
      // Respaldo: si el endpoint nuevo falla, se usa el listado anterior (sin horas)
      error: () =>
        this.contratoService.listarPagos(idContrato).subscribe({
          next: (pagos) =>
            this.pagosPorContrato.update((actual) => ({ ...actual, [idContrato]: pagos as PagoHistorial[] })),
        }),
    });
  }

  toggleDetalleMensual(idContrato: number): void {
    this.detalleMensual.update((actual) => ({ ...actual, [idContrato]: !actual[idContrato] }));
  }

  cuotasVisibles(contrato: Contrato): CronogramaCuota[] {
    const todas = this.cronogramaPorContrato()[contrato.id] ?? [];
    if (contrato.frecuencia_cuota === 'anual' && !this.detalleMensual()[contrato.id]) {
      return todas.filter((c) => c.requiere_pago);
    }
    return todas;
  }

  // ---- Cronograma del drawer: capital, amortización e intereses (mismas columnas del simulado) ----

  private num(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  /** Monto financiado del contrato: base del capital y de los totales */
  private financiadoDe(contrato: Contrato): number {
    const guardado = this.num((contrato as any).saldo_financiado);
    if (guardado !== null && guardado > 0) return guardado;
    return Math.max(Number(contrato.precio_total ?? 0) - Number(contrato.inicial_abonado ?? 0), 0);
  }

  /** Abonos a capital ya aplicados: el capital vigente baja en la fecha efectiva de cada uno */
  private amortizacionesDe(idContrato: number): { fe: string; aCapital: number; monto: number }[] {
    return (this.pagosPorContrato()[idContrato] ?? [])
      .filter((p) => p.tipo === 'amortizacion' && p.estado === 'validado' && !!p.detalle_amortizacion)
      .map((p) => ({
        fe: String(p.detalle_amortizacion.fecha_efectiva).slice(0, 10),
        aCapital: Number(p.detalle_amortizacion.a_capital ?? 0),
        monto: Number(p.monto ?? 0),
      }))
      .sort((a, b) => a.fe.localeCompare(b.fe));
  }

  /** Suma de los abonos a capital: se agrega a las cuotas para que los totales de interés cuadren */
  private montoAmortizado(idContrato: number): number {
    return this.amortizacionesDe(idContrato).reduce((acc, a) => acc + a.monto, 0);
  }

  /**
   * Filas que se muestran en el drawer.
   * Capital = vigente ANTES de amortizar; el interés acumulado se reinicia en cada fecha de pago.
   */
  filasDrawer = computed<FilaCrono[]>(() => {
    const ct = this.contratoDrawer();
    if (!ct) return [];
    const todas = (this.cronogramaPorContrato()[ct.id] ?? []) as any[];
    let capital = this.financiadoDe(ct);
    let corrido = 0;
    const anual = ct.frecuencia_cuota === 'anual';
    const abonos = [...this.amortizacionesDe(ct.id)];

    const filas = todas.map((c) => {
      const paga = !!c.requiere_pago;
      const interesMensual = this.num(c.interes_mensual) ?? 0;
      corrido += interesMensual;

      // Después de un abono a capital, el capital vigente baja desde la primera fila posterior a su fecha efectiva
      const fechaFila = String(c.fecha_pago_programada).slice(0, 10);
      while (abonos.length && abonos[0].fe < fechaFila) {
        capital = Math.max(Math.round((capital - abonos.shift()!.aCapital) * 100) / 100, 0);
      }

      // Anual: interés acumulado del período (se reinicia en cada pago). Resto de frecuencias: interés de esa cuota.
      const acumulado = anual ? (this.num(c.interes_acumulado) ?? corrido) : interesMensual;
      const cuota = paga ? Number(c.monto_cuota ?? 0) : 0;
      const amortizacion = paga ? (this.num(c.amortizacion) ?? Math.max(cuota - acumulado, 0)) : 0;

      // Cuota con pago parcial: se muestra lo que FALTA, no el monto original
      const r2 = (n: number) => Math.round(n * 100) / 100;
      const pagado = paga && c.estado !== 'pagada' ? Number(c.monto_pagado ?? 0) : 0;
      const falta = pagado > 0 ? Math.max(r2(cuota - pagado), 0) : cuota;
      const amortFalta = pagado > 0 ? Math.max(r2(falta - acumulado), 0) : amortizacion;
      const capitalMostrado = pagado > 0 ? Math.max(r2(capital - (amortizacion - amortFalta)), 0) : capital;

      const fila: FilaCrono = {
        c, paga,
        capital: capitalMostrado,
        amortizacion: amortFalta,
        acumulado,
        cuota: falta,
        interesMensual,
        pagado,
        cuotaOriginal: cuota,
      };

      if (paga) corrido = 0;
      capital = Math.max(Math.round((capital - amortizacion) * 100) / 100, 0);
      return fila;
    });

    const soloPagos = ct.frecuencia_cuota === 'anual' && !this.detalleMensual()[ct.id];
    return soloPagos ? filas.filter((f) => f.paga) : filas;
  });

  /** Totales como en el Excel: amortización = monto financiado, interés = cuotas - financiado */
  totalesDrawer = computed(() => {
    const ct = this.contratoDrawer();
    if (!ct) return { amortizacion: 0, interes: 0, cuota: 0 };
    const r = (n: number) => Math.round(n * 100) / 100;
    const financiado = this.financiadoDe(ct);
    const cuota = r(
      (this.cronogramaPorContrato()[ct.id] ?? [])
        .filter((c) => c.requiere_pago)
        .reduce((acc, c) => acc + Number(c.monto_cuota ?? 0), 0) + this.montoAmortizado(ct.id)
    );
    return { amortizacion: r(financiado), interes: r(Math.max(cuota - financiado, 0)), cuota };
  });

  /** "Katherine Galvez Villanes" -> "Katherine Galvez". Con 4 palabras toma nombre + primer apellido. */
  nombreCorto(n?: string | null): string {
    const p = (n ?? '').trim().split(/\s+/).filter(Boolean);
    if (p.length === 0) return '—';
    if (p.length >= 4) return `${p[0]} ${p[2]}`;
    return p.slice(0, 2).join(' ');
  }

  /** Iniciales para el avatar: "Katherine Galvez" -> "KG" */
  iniciales(n?: string | null): string {
    const c = this.nombreCorto(n);
    if (c === '—') return '?';
    return c
      .split(' ')
      .map((x) => x.charAt(0))
      .join('')
      .toUpperCase();
  }

  private readonly MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

  /** "2026-10-26" -> "26 oct 2026". Fecha pura: no se convierte de zona horaria. */
  fechaCorta(f?: string | null): string {
    if (!f) return '—';
    const [y, m, d] = String(f).slice(0, 10).split('-');
    const mes = this.MESES[Number(m) - 1];
    return y && mes && d ? `${d} ${mes} ${y}` : String(f);
  }

  /** Momento exacto en hora de Lima: fecha ("30 nov 2026") y hora ("12:55 p. m."). El backend guarda UTC sin zona. */
  momentoPartes(
    p: PagoHistorial,
    campo: 'created_at' | 'validado_at' | 'facturado_at' | 'voucher_corregido_at'
  ): { fecha: string; hora: string } | null {
    const v = (p as unknown as Record<string, string | null | undefined>)[campo];
    if (!v) return null;
    const iso = /([zZ]|[+-]\d{2}:?\d{2})$/.test(v) ? v : v + 'Z';
    const dt = new Date(iso);
    if (isNaN(dt.getTime())) return null;
    const partes = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Lima',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(dt);
    const g = (t: string) => partes.find((x) => x.type === t)?.value ?? '';
    const h24 = Number(g('hour'));
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return {
      fecha: `${g('day')} ${this.MESES[Number(g('month')) - 1]} ${g('year')}`,
      hora: `${h12}:${g('minute')} ${h24 >= 12 ? 'p. m.' : 'a. m.'}`,
    };
  }

  fmtFecha(f: string | null | undefined): string {
    if (!f) return '—';
    const [y, m, d] = String(f).slice(0, 10).split('-');
    return d && m && y ? `${d}/${m}/${y}` : String(f);
  }

  resumen(contrato: Contrato): ResumenContrato {
    const cuotas = (this.cronogramaPorContrato()[contrato.id] ?? []).filter((c) => c.requiere_pago);
    const pagos = (this.pagosPorContrato()[contrato.id] ?? []).filter(
      (p) => p.estado === 'validado' && p.tipo !== 'inicial' && p.tipo !== 'contado'
    );

    const totalPagado = pagos.reduce((acc, p) => acc + Number(p.monto), 0);
    const totalCuotas = cuotas.reduce((acc, c) => acc + Number(c.monto_cuota), 0) + this.montoAmortizado(contrato.id);
    const saldoPendiente = Math.max(totalCuotas - totalPagado, 0);
    const cuotasPagadas = cuotas.filter((c) => c.estado === 'pagada').length;
    const cuotasPendientes = cuotas.filter((c) => c.estado === 'pendiente' || c.estado === 'parcial').length;
    const cuotasVencidas = cuotas.filter((c) => c.estado === 'vencida').length;
    const interesTotal = Math.max(Math.round((totalCuotas - this.financiadoDe(contrato)) * 100) / 100, 0);
    const proxima = cuotas.find((c) => c.estado !== 'pagada');

    return {
      totalPagado,
      saldoPendiente,
      cuotasPagadas,
      cuotasPendientes,
      cuotasVencidas,
      interesTotal,
      proximaFecha: proxima ? proxima.fecha_pago_programada : null,
    };
  }

  /** Porcentaje pagado (0-100) para la barra del encabezado */
  pctPagado(r: ResumenContrato): number {
    const total = r.totalPagado + r.saldoPendiente;
    return total > 0 ? Math.min(Math.round((r.totalPagado / total) * 100), 100) : 0;
  }

  urlCompleta(relativa?: string): string | null {
    if (!relativa) return null;
    if (relativa.startsWith('http://') || relativa.startsWith('https://')) return relativa;
    return this.api.apiUrl + relativa;
  }
  
  esImagen(url: string): boolean {
    return /\.(jpg|jpeg|png)$/i.test(url);
  }

  abrirComprobante(relativa?: string): void {
    const url = this.urlCompleta(relativa);
    if (!url) return;
    this.comprobanteUrlActual.set(url);
    this.modalComprobanteAbierto.set(true);
  }


    verVenta(c: Contrato, event: Event): void {
    event.stopPropagation(); // no abrir el drawer
    if (c.id_venta) this.abrirVenta(c.id_venta);
  }

  etiquetaTramite(t?: string | null): string {
    const mapa: Record<string, string> = { pendiente: 'Pendiente', en_proceso: 'En proceso', concretado: 'Concretado' };
    return t ? (mapa[t] ?? t) : '';
  }

  etiquetaUbic(u: DocumentoUbicacion): string {
    const mapa: Record<string, string> = {
      notaria: 'Notaría', juez_de_paz: 'Juez de Paz', municipalidad: 'Municipalidad',
      archivo_central: 'Archivo Central', otro: 'Otro',
    };
    const base = mapa[u.ubicacion] ?? u.ubicacion;
    return u.notaria_nombre ? `${base} (${u.notaria_nombre})` : base;
  }

  /** Los 4 documentos de la venta con su archivo, ubicación y estado de trámite */
  documentosVenta(v: Venta) {
    const ub = new Map(this.ubicacionesActuales(v).map((u) => [u.tipo_documento, u]));
    const contado = v.forma_pago === 'contado';
    const defs = [
      { clave: contado ? 'minuta' : 'contrato_preparatorio', etiqueta: contado ? 'Minuta' : 'Contrato Preparatorio', url: v.documento_generado_url },
      { clave: 'firmado', etiqueta: 'Documento firmado', url: v.documento_firmado_url },
      { clave: 'escritura', etiqueta: 'Escritura pública', url: v.escritura_url },
      { clave: 'titulo', etiqueta: 'Título de propiedad', url: v.titulo_url },
    ];
    return defs.map((d) => {
      const u = ub.get(d.clave);
      return { ...d, hecho: !!d.url, ubicacion: u ? this.etiquetaUbic(u) : null, tramite: u?.estado_tramite ?? null };
    });
  }

  /** Checklist de documentos de un contrato, según la fase de su venta */
  pasosDoc(c: Contrato): { etiqueta: string; hecho: boolean }[] {
    const f = c.fase_documental;
    if (!f || f === 'cancelada' || f === 'anulada') return [];
    const niveles: Record<string, number> = {
      iniciada: 0, documento_generado: 1, documento_firmado: 2,
      escriturada: 3, titulada: 4, finalizada: 4,
    };
    const nivel = niveles[f] ?? 0;
    const etiquetas = [
      c.forma_pago === 'contado' ? 'Minuta' : 'Contrato prep.',
      'Firmado',
      'Escritura pública',
      'Título',
    ];
    return etiquetas.map((etiqueta, i) => ({ etiqueta, hecho: i < nivel }));
  }


  nombreDocBase(c: Contrato): string {
    return c.forma_pago === 'contado' ? 'Minuta' : 'Contrato prep.';
  }

  etiquetaFase(f?: string | null): string {
    if (!f) return 'Sin venta';
    if (f === 'cancelada') return 'Cancelada';
    if (f === 'anulada') return 'Anulada';
    return this.fases.find((x) => x.clave === f)?.etiqueta ?? f;
  }

  /** Último registro por tipo de documento (evita duplicados en el drawer) */
  ubicacionesActuales(venta: Venta): DocumentoUbicacion[] {
    const m = new Map<string, DocumentoUbicacion>();
    for (const u of [...venta.ubicaciones].sort((a, b) => a.id - b.id)) m.set(u.tipo_documento, u);
    return [...m.values()];
  }
  clienteTitular(contrato: Contrato): ContratoClienteInfo | undefined {
    return contrato.clientes.find((c) => c.rol === 'titular') ?? contrato.clientes[0];
  }

  /** Razón social si es empresa; nombres y apellidos si es persona */
  nombreCliente(cl?: ContratoClienteInfo | null): string {
    if (!cl) return '—';
    return (cl.nombre || `${cl.nombres ?? ''} ${cl.apellidos ?? ''}`).trim() || '—';
  }

  cerrarComprobante(): void {
    this.modalComprobanteAbierto.set(false);
    this.comprobanteUrlActual.set(null);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.modalComprobanteAbierto()) {
      this.cerrarComprobante();
      return;
    }
    if (this.modalVariasAbierto()) {
      this.cerrarModalVarias();
      return;
    }
    if (this.modalEditarPagoAbierto()) {
      this.cerrarEditarPago();
      return;
    }
    if (this.modalPagoAbierto()) {
      this.cerrarModalPago();
      return;
    }
    if (this.modalAbierto()) {
      this.cerrarModal();
      return;
    }
    if (this.drawerAbierto()) {
      this.cerrarDrawer();
    }
  }

  // ---- Nuevo contrato ----

  abrirNuevoContrato(): void {
    this.numeroContrato = '';
    this.idLote = null;
    this.fechaContrato = new Date().toISOString().slice(0, 10);
    this.formaPago = 'contado';
    this.frecuenciaCuota = 'mensual';
    this.precioTotal = null;
    this.inicialAbonado = 0;
    this.fechaAbono = '';
    this.numeroCuotas = null;
    this.tieneInteres = false;
    this.tem = null;
    this.fechaInicioInteres = '';
    this.tipoContrato = '';
    this.observaciones = '';
    this.tipoDocumento = 'DNI';
    this.numeroDocumento = '';
    this.nombresCliente = '';
    this.apellidosCliente = '';
    this.correoCliente = '';
    this.telefonoCliente = '';
    this.direccionCliente = '';
    this.error.set(null);
    this.modalAbierto.set(true);
  }


  nuevaVenta(): void {
    this.router.navigateByUrl('/dashboard/ventas/nueva');
  }

  onLoteSeleccionado(): void {
    const lote = this.lotesLibres().find((l) => l.id === this.idLote);
    if (!lote) return;
    this.precioTotal =
      this.formaPago === 'contado'
        ? Number(lote.precio_total_contado ?? lote.precio_total_base ?? 0)
        : Number(lote.precio_total_financiado ?? lote.precio_total_base ?? 0);
  }

  onFormaPagoChange(): void {
    this.onLoteSeleccionado();
  }

  cerrarModal(): void {
    this.modalAbierto.set(false);
  }

  guardarContrato(): void {
    if (!this.idProyectoSeleccionado || !this.idLote || !this.numeroContrato || !this.precioTotal) {
      this.error.set('Completa lote, número de contrato y precio total');
      return;
    }
    if (!this.numeroDocumento || !this.nombresCliente || !this.apellidosCliente) {
      this.error.set('Completa los datos del cliente titular');
      return;
    }
    if (this.formaPago === 'credito' && (!this.numeroCuotas || this.numeroCuotas <= 0)) {
      this.error.set('Indica el número de cuotas para un crédito');
      return;
    }

    const payload: ContratoCreate = {
      numero_contrato: this.numeroContrato,
      id_lote: this.idLote,
      fecha_contrato: this.fechaContrato,
      precio_total: this.precioTotal,
      inicial_abonado: this.inicialAbonado || 0,
      fecha_abono: this.fechaAbono || undefined,
      tiene_interes: this.formaPago === 'credito' ? this.tieneInteres : false,
      forma_pago: this.formaPago,
      frecuencia_cuota: this.formaPago === 'credito' ? this.frecuenciaCuota : 'mensual',
      saldo_financiado: this.formaPago === 'credito' ? this.saldoFinanciado : 0,
      numero_cuotas: this.formaPago === 'credito' ? this.numeroCuotas! : 0,
      tem: this.tieneInteres ? this.tem ?? undefined : undefined,
      fecha_inicio_interes: this.tieneInteres ? this.fechaInicioInteres || undefined : undefined,
      tipo_contrato: this.tipoContrato || undefined,
      observaciones: this.observaciones || undefined,
      clientes: [
        {
          rol: 'titular',
          cliente_nuevo: {
            tipo_documento: this.tipoDocumento,
            numero_documento: this.numeroDocumento,
            nombres: this.nombresCliente,
            apellidos: this.apellidosCliente,
            correo: this.correoCliente || undefined,
            telefono: this.telefonoCliente || undefined,
            direccion: this.direccionCliente || undefined,
          },
        },
      ],
    };

    this.guardando.set(true);
    this.error.set(null);

    this.contratoService.crear(payload).subscribe({
      next: () => {
        this.guardando.set(false);
        this.modalAbierto.set(false);
        this.cargarContratos();
        this.cargarLotesLibres();
      },
      error: (err) => {
        this.guardando.set(false);
        this.error.set(err?.error?.detail ?? 'Error al crear el contrato');
      },
    });
  }

  // ---- Registrar pago ----

  abrirRegistrarPago(idContrato: number, cuota: CronogramaCuota): void {
    this.contratoPagoId = idContrato;
    this.cuotaSeleccionada = cuota;
    this.montoPago = Number(cuota.monto_cuota) - Number(cuota.monto_pagado ?? 0);
    this.fechaPago = new Date().toISOString().slice(0, 10);
    this.metodoPago = 'efectivo';
    this.numeroOperacion = '';
    this.observacionPago = '';
    this.archivoComprobante = null;
    this.errorPago.set(null);
    this.modalPagoAbierto.set(true);
  }

  cerrarModalPago(): void {
    this.modalPagoAbierto.set(false);
  }

  // ---- Pagar varias cuotas ----
  modalVariasAbierto = signal(false);
  montoAbono: number | null = null;

  pendientesDe(idContrato: number): CronogramaCuota[] {
    return (this.cronogramaPorContrato()[idContrato] ?? [])
      .filter((c) => c.requiere_pago && c.estado !== 'pagada')
      .sort((a, b) => a.numero_cuota - b.numero_cuota);
  }

  /** Reparte el monto escrito entre las cuotas pendientes, igual que lo hace el servidor */
  get repartoAbono(): {
    filas: { numero: number; vence: string; falta: number; aplica: number; queda: number }[];
    sobrante: number;
    maxAbono: number;
  } | null {
    const ct = this.contratoDrawer();
    if (!ct) return null;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const pend = this.pendientesDe(ct.id);
    const nVenc = pend.filter((c) => String(c.fecha_pago_programada).slice(0, 10) <= this.fechaPago).length;
    const elegibles = ct.tiene_interes ? pend.slice(0, nVenc + 1) : pend;
    const faltaDe = (c: CronogramaCuota) => r2(Number(c.monto_cuota) - Number(c.monto_pagado ?? 0));
    const maxAbono = r2(elegibles.reduce((a, c) => a + faltaDe(c), 0));

    let restante = r2(Number(this.montoAbono) || 0);
    const filas: { numero: number; vence: string; falta: number; aplica: number; queda: number }[] = [];
    for (const c of elegibles) {
      if (restante <= 0) break;
      const falta = faltaDe(c);
      const aplica = Math.min(restante, falta);
      restante = r2(restante - aplica);
      filas.push({
        numero: c.numero_pago ?? c.numero_cuota,
        vence: c.fecha_pago_programada,
        falta,
        aplica,
        queda: r2(falta - aplica),
      });
    }
    return { filas, sobrante: restante, maxAbono };
  }

  abrirPagarVarias(idContrato: number): void {
    this.contratoPagoId = idContrato;
    this.montoAbono = null;
    this.fechaPago = new Date().toISOString().slice(0, 10);
    this.metodoPago = 'transferencia';
    this.numeroOperacion = '';
    this.observacionPago = '';
    this.archivoComprobante = null;
    this.errorPago.set(null);
    this.modalVariasAbierto.set(true);
  }

  cerrarModalVarias(): void {
    this.modalVariasAbierto.set(false);
  }

  guardarPagoVarias(): void {
    const rep = this.repartoAbono;
    if (!this.contratoPagoId || !rep || !this.montoAbono || this.montoAbono <= 0 || rep.filas.length === 0) {
      this.errorPago.set('Indica el monto del abono');
      return;
    }
    if (rep.sobrante > 0) {
      this.errorPago.set(
        `El abono supera lo que se puede cubrir ahora (S/ ${rep.maxAbono.toFixed(2)}). Para adelantar capital usa «Amortizar capital»`
      );
      return;
    }
    if (!this.archivoComprobante) {
      this.errorPago.set('Debes adjuntar el comprobante de pago (imagen o PDF)');
      return;
    }
    this.guardandoPago.set(true);
    this.errorPago.set(null);

    const formData = new FormData();
    formData.append('archivo', this.archivoComprobante);

    this.contratoService.subirComprobante(formData).subscribe({
      next: (res) => {
        const payload: PagoCreate = {
          abono_libre: true,
          monto: Math.round(this.montoAbono! * 100) / 100,
          fecha_pago: this.fechaPago,
          metodo_pago: this.metodoPago,
          numero_operacion: this.numeroOperacion || undefined,
          observacion: this.observacionPago || undefined,
          comprobante_url: res.url,
        };
        this.contratoService.registrarPago(this.contratoPagoId!, payload).subscribe({
          next: () => {
            this.guardandoPago.set(false);
            this.modalVariasAbierto.set(false);
            this.toastService.exito('Pago enviado a Caja para su validación');
            this.cargarCronograma(this.contratoPagoId!);
          },
          error: (err) => {
            this.guardandoPago.set(false);
            this.errorPago.set(err?.error?.detail ?? 'Error al registrar el pago');
          },
        });
      },
      error: (err) => {
        this.guardandoPago.set(false);
        this.errorPago.set(err?.error?.detail ?? 'Error al subir el comprobante');
      },
    });
  }


  // ---- Editar pago ----
  modalEditarPagoAbierto = signal(false);
  guardandoEdicionPago = signal(false);
  subiendoComprobanteEdicion = signal(false);
  errorEditarPago = signal<string | null>(null);
  pagoEditando: Pago | null = null;
  contratoEditPagoId: number | null = null;
  editarPagoForm = {
    monto: null as number | null,
    fecha_pago: '',
    metodo_pago: 'efectivo',
    numero_operacion: '',
    observacion: '',
    comprobante_url: '',
  };

  /** Editable mientras no esté aplicado a las cuotas */
  puedeEditarPago(p: Pago): boolean {
    if (!this.auth.puede('ver_pagos')) return false;
    if (p.estado === 'rechazado') return true;
    if (!['pendiente_caja', 'pendiente_facturacion'].includes(p.estado)) return false;
    if (this.auth.puede('editar_pago')) return true;
    const u = this.auth.usuario();
    const registro = (p as PagoHistorial).registrado_por;
    const ejecutivoContrato = this.contratoDrawer()?.id_ejecutivo;
    return !!u && (registro === u.id || ejecutivoContrato === u.id);
  }
  pagosRechazados(idContrato: number): Pago[] {
    return (this.pagosPorContrato()[idContrato] ?? []).filter((p) => p.estado === 'rechazado');
  }

  get montoPagoEditable(): boolean {
    const t = this.pagoEditando?.tipo;
    return t !== 'amortizacion' && t !== 'cancelacion';
  }

  abrirEditarPago(idContrato: number, p: Pago): void {
    this.contratoEditPagoId = idContrato;
    this.pagoEditando = p;
    this.editarPagoForm = {
      monto: Number(p.monto),
      fecha_pago: String(p.fecha_pago).slice(0, 10),
      metodo_pago: p.metodo_pago ?? 'efectivo',
      numero_operacion: p.numero_operacion ?? '',
      observacion: (p as any).observacion ?? '',
      comprobante_url: p.comprobante_url ?? '',
    };
    this.errorEditarPago.set(null);
    this.modalEditarPagoAbierto.set(true);
  }

  cerrarEditarPago(): void {
    this.modalEditarPagoAbierto.set(false);
    this.pagoEditando = null;
  }

  async onArchivoEdicionPago(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(file.type)) {
      this.errorEditarPago.set('Solo se permiten archivos JPG, PNG o PDF');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      this.errorEditarPago.set('El archivo no debe superar los 8MB');
      return;
    }
    this.errorEditarPago.set(null);
    this.subiendoComprobanteEdicion.set(true);
    const formData = new FormData();
    formData.append('archivo', await comprimirImagen(file));
    this.contratoService.subirComprobante(formData).subscribe({
      next: (res) => {
        this.editarPagoForm.comprobante_url = res.url;
        this.subiendoComprobanteEdicion.set(false);
      },
      error: (err) => {
        this.subiendoComprobanteEdicion.set(false);
        this.errorEditarPago.set(err?.error?.detail ?? 'No se pudo subir el comprobante');
      },
    });
  }

  guardarEdicionPago(): void {
    const p = this.pagoEditando;
    const f = this.editarPagoForm;
    if (!p) return;
    if (this.montoPagoEditable && (!f.monto || f.monto <= 0)) {
      this.errorEditarPago.set('Indica un monto válido');
      return;
    }
    if (!f.fecha_pago || !f.comprobante_url) {
      this.errorEditarPago.set('La fecha y el comprobante son obligatorios');
      return;
    }
    this.guardandoEdicionPago.set(true);
    this.errorEditarPago.set(null);
    this.pagoService
      .actualizar(p.id, {
        ...(this.montoPagoEditable ? { monto: f.monto! } : {}),
        fecha_pago: f.fecha_pago,
        metodo_pago: f.metodo_pago,
        numero_operacion: f.numero_operacion.trim() || null,
        observacion: f.observacion.trim() || null,
        comprobante_url: f.comprobante_url,
      })
      .subscribe({
        next: () => {
          this.guardandoEdicionPago.set(false);
          this.modalEditarPagoAbierto.set(false);
          this.toastService.exito(p.estado === 'rechazado' ? 'Pago corregido y reenviado a Caja' : 'Pago actualizado');
          if (this.contratoEditPagoId) this.cargarCronograma(this.contratoEditPagoId);
        },
        error: (err) => {
          this.guardandoEdicionPago.set(false);
          this.errorEditarPago.set(err?.error?.detail ?? 'No se pudo actualizar el pago');
        },
      });
  }

  // ---- Rehacer un pago validado con monto o fecha equivocados (gerencia / admin) ----
  modalRehacerAbierto = signal(false);
  guardandoRehacer = signal(false);
  subiendoRehacer = signal(false);
  errorRehacer = signal<string | null>(null);
  pagoRehacer: Pago | null = null;
  contratoRehacerId: number | null = null;
  rehacerForm = { monto: null as number | null, fecha_pago: '', metodo_pago: '', numero_operacion: '', voucher_url: '', motivo: '' };

  puedeRehacerPago(p: Pago): boolean {
    return p.estado === 'validado' && !['amortizacion', 'cancelacion'].includes(p.tipo ?? '') && this.auth.puede('aprobar_autorizacion');
  }

  abrirRehacerPago(idContrato: number, p: Pago): void {
    this.contratoRehacerId = idContrato;
    this.pagoRehacer = p;
    this.rehacerForm = {
      monto: Number(p.monto),
      fecha_pago: String(p.fecha_pago).slice(0, 10),
      metodo_pago: p.metodo_pago ?? '',
      numero_operacion: p.numero_operacion ?? '',
      voucher_url: '',
      motivo: '',
    };
    this.errorRehacer.set(null);
    this.modalRehacerAbierto.set(true);
  }

  cerrarRehacerPago(): void {
    this.modalRehacerAbierto.set(false);
    this.pagoRehacer = null;
  }

  async onArchivoRehacer(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(file.type)) {
      this.errorRehacer.set('Solo se permiten archivos JPG, PNG o PDF');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      this.errorRehacer.set('El archivo no debe superar los 8MB');
      return;
    }
    this.errorRehacer.set(null);
    this.subiendoRehacer.set(true);
    const formData = new FormData();
    formData.append('archivo', await comprimirImagen(file));
    this.contratoService.subirComprobante(formData).subscribe({
      next: (res) => {
        this.rehacerForm.voucher_url = res.url;
        this.subiendoRehacer.set(false);
      },
      error: (err) => {
        this.subiendoRehacer.set(false);
        this.errorRehacer.set(err?.error?.detail ?? 'No se pudo subir el voucher');
      },
    });
  }

  guardarRehacerPago(): void {
    const p = this.pagoRehacer;
    const f = this.rehacerForm;
    if (!p) return;
    const motivo = f.motivo.trim();
    if (motivo.length < 5) {
      this.errorRehacer.set('Escribe el motivo (mínimo 5 letras)');
      return;
    }
    if (!f.monto || f.monto <= 0) {
      this.errorRehacer.set('Indica un monto válido');
      return;
    }
    const payload: { motivo: string; monto?: number; fecha_pago?: string; metodo_pago?: string; numero_operacion?: string; voucher_url?: string } = { motivo };
    if (f.monto !== Number(p.monto)) payload.monto = f.monto;
    if (f.fecha_pago && f.fecha_pago !== String(p.fecha_pago).slice(0, 10)) payload.fecha_pago = f.fecha_pago;
    if (f.metodo_pago && f.metodo_pago !== (p.metodo_pago ?? '')) payload.metodo_pago = f.metodo_pago;
    if (f.numero_operacion.trim() && f.numero_operacion.trim() !== (p.numero_operacion ?? '')) payload.numero_operacion = f.numero_operacion.trim();
    if (f.voucher_url) payload.voucher_url = f.voucher_url;
    if (Object.keys(payload).length === 1) {
      this.errorRehacer.set('Cambia el monto, la fecha, el voucher o el N° de operación');
      return;
    }
    if (!confirm('Se anulará este pago y se creará uno nuevo que volverá a Caja y Facturación. El comprobante anterior requerirá nota de crédito. ¿Continuar?')) return;
    this.guardandoRehacer.set(true);
    this.errorRehacer.set(null);
    this.pagoService.rehacer(p.id, payload).subscribe({
      next: () => {
        this.guardandoRehacer.set(false);
        this.modalRehacerAbierto.set(false);
        this.toastService.exito('Pago rehecho: pasó a Caja y Facturación');
        this.cargarContratos(true);
        if (this.contratoRehacerId) this.cargarCronograma(this.contratoRehacerId);
      },
      error: (err) => {
        this.guardandoRehacer.set(false);
        this.errorRehacer.set(err?.error?.detail ?? 'No se pudo rehacer el pago');
      },
    });
  }

  // ---- Corregir voucher de un pago ya validado (solo Caja) ----
  modalVoucherAbierto = signal(false);
  guardandoVoucher = signal(false);
  subiendoVoucher = signal(false);
  errorVoucher = signal<string | null>(null);
  pagoVoucher: Pago | null = null;
  contratoVoucherId: number | null = null;
  voucherForm = { voucher_url: '', numero_operacion: '', metodo_pago: '', motivo: '' };

  puedeCorregirVoucher(p: Pago): boolean {
    return p.estado === 'validado' && this.auth.puede('validar_pago');
  }

  abrirCorregirVoucher(idContrato: number, p: Pago): void {
    this.contratoVoucherId = idContrato;
    this.pagoVoucher = p;
    this.voucherForm = {
      voucher_url: '',
      numero_operacion: p.numero_operacion ?? '',
      metodo_pago: p.metodo_pago ?? '',
      motivo: '',
    };
    this.errorVoucher.set(null);
    this.modalVoucherAbierto.set(true);
  }

  cerrarCorregirVoucher(): void {
    this.modalVoucherAbierto.set(false);
    this.pagoVoucher = null;
  }

  async onArchivoVoucher(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(file.type)) {
      this.errorVoucher.set('Solo se permiten archivos JPG, PNG o PDF');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      this.errorVoucher.set('El archivo no debe superar los 8MB');
      return;
    }
    this.errorVoucher.set(null);
    this.subiendoVoucher.set(true);
    const formData = new FormData();
    formData.append('archivo', await comprimirImagen(file));
    this.contratoService.subirComprobante(formData).subscribe({
      next: (res) => {
        this.voucherForm.voucher_url = res.url;
        this.subiendoVoucher.set(false);
      },
      error: (err) => {
        this.subiendoVoucher.set(false);
        this.errorVoucher.set(err?.error?.detail ?? 'No se pudo subir el voucher');
      },
    });
  }

  guardarVoucher(): void {
    const p = this.pagoVoucher;
    const f = this.voucherForm;
    if (!p) return;
    const motivo = f.motivo.trim();
    if (motivo.length < 5) {
      this.errorVoucher.set('Escribe el motivo de la corrección (mínimo 5 letras)');
      return;
    }
    const payload: { voucher_url?: string; numero_operacion?: string; metodo_pago?: string; motivo: string } = { motivo };
    if (f.voucher_url) payload.voucher_url = f.voucher_url;
    if (f.numero_operacion.trim() && f.numero_operacion.trim() !== (p.numero_operacion ?? '')) {
      payload.numero_operacion = f.numero_operacion.trim();
    }
    if (f.metodo_pago && f.metodo_pago !== (p.metodo_pago ?? '')) payload.metodo_pago = f.metodo_pago;
    if (!payload.voucher_url && !payload.numero_operacion && !payload.metodo_pago) {
      this.errorVoucher.set('Sube el voucher correcto o cambia el N° de operación o el método');
      return;
    }
    this.guardandoVoucher.set(true);
    this.errorVoucher.set(null);
    this.pagoService.corregirVoucher(p.id, payload).subscribe({
      next: () => {
        this.guardandoVoucher.set(false);
        this.modalVoucherAbierto.set(false);
        this.toastService.exito('Voucher corregido y registrado en auditoría');
        if (this.contratoVoucherId) this.cargarCronograma(this.contratoVoucherId);
      },
      error: (err) => {
        this.guardandoVoucher.set(false);
        this.errorVoucher.set(err?.error?.detail ?? 'No se pudo corregir el voucher');
      },
    });
  }

  private suscripcionSocket?: Subscription;
  private timerAmort: any;
  private timerCancel: any;

  // ---- Regenerar cronograma (todas las frecuencias + simulación automática) ----
  private timerRegen: any;
  modalRegenAbierto = signal(false);
  regenContrato: Contrato | null = null;
  regenFrecuencia = 'mensual';
  regenPlazo: number | null = null;
  regenTea: number | null = null;
  regenFechaBase = '';
  regenMotivo = '';
  regenCuotas: { fecha: string; monto: number | null }[] = [];
  regenGenN: number | null = null;
  regenGenCada: number | null = 1;
  regenGenFinMes = false;
  regenSimulando = signal(false);
  regenGuardando = signal(false);
  regenError = signal<string | null>(null);
  regenResultado = signal<RegenerarCronogramaResultado | null>(null);
  private regenClaveOk = '';
  readonly regenFrecuencias = [
    { v: 'mensual', t: 'Mensual' },
    { v: 'bimestral', t: 'Bimestral' },
    { v: 'trimestral', t: 'Trimestral' },
    { v: 'semestral', t: 'Semestral' },
    { v: 'anual', t: 'Anual (con detalle mensual)' },
    { v: 'unico', t: 'Pago único al vencimiento' },
    { v: 'personalizado', t: 'Cronograma personalizado' },
  ];
  private readonly mesesPorFrecuencia: Record<string, number> = {
    mensual: 1, bimestral: 2, trimestral: 3, semestral: 6, anual: 12,
  };

  get puedeRegenerarCronograma(): boolean {
    return this.auth.puede('aprobar_autorizacion');
  }

  get regenMostrarTea(): boolean {
    return this.regenFrecuencia === 'personalizado' || (this.regenPlazo ?? 0) > 24;
  }

  private regenBase(): Record<string, unknown> {
    const pers = this.regenFrecuencia === 'personalizado';
    return {
      frecuencia_cuota: this.regenFrecuencia,
      plazo_meses: pers ? null : this.regenPlazo,
      tea: this.regenMostrarTea && this.regenTea != null ? this.regenTea : null,
      fecha_base: this.regenFechaBase || null,
      cuotas_personalizadas: pers
        ? this.regenCuotas.map((c) => ({ fecha: c.fecha, monto: c.monto && c.monto > 0 ? c.monto : null }))
        : null,
    };
  }

  private regenClaveActual(): string {
    return JSON.stringify(this.regenBase());
  }

  private regenListo(): boolean {
    if (this.regenFrecuencia === 'personalizado') {
      return this.regenCuotas.length > 0 && this.regenCuotas.every((c) => !!c.fecha);
    }
    return (this.regenPlazo ?? 0) > 0;
  }

  get regenVigente(): boolean {
    return !!this.regenResultado() && this.regenClaveOk === this.regenClaveActual();
  }

  abrirRegenerar(ct: Contrato): void {
    this.regenContrato = ct;
    const filas = (this.cronogramaPorContrato()[ct.id] ?? []).filter((c) => c.requiere_pago);
    this.regenFrecuencia = ct.frecuencia_cuota === 'custom' ? 'personalizado' : ct.frecuencia_cuota || 'mensual';
    const meses = this.mesesPorFrecuencia[this.regenFrecuencia];
    this.regenPlazo = meses ? Math.max(ct.numero_cuotas || 1, 1) * meses : this.regenFrecuencia === 'unico' ? 12 : null;
    this.regenTea = ct.tea != null && ct.tea !== '' ? Number(ct.tea) : null;
    this.regenFechaBase = '';
    this.regenMotivo = '';
    this.regenCuotas =
      this.regenFrecuencia === 'personalizado'
        ? filas.map((c) => ({ fecha: String(c.fecha_pago_programada).slice(0, 10), monto: null }))
        : [];
    this.regenGenN = null;
    this.regenGenCada = 1;
    this.regenGenFinMes = false;
    this.regenError.set(null);
    this.regenResultado.set(null);
    this.regenClaveOk = '';
    this.modalRegenAbierto.set(true);
    this.programarRegen();
  }

  cerrarRegenerar(): void {
    clearTimeout(this.timerRegen);
    this.modalRegenAbierto.set(false);
    this.regenContrato = null;
    this.regenResultado.set(null);
    this.regenSimulando.set(false);
  }

  /** Se llama en cada cambio de campo: simula sola, sin botón. */
  programarRegen(): void {
    clearTimeout(this.timerRegen);
    this.regenError.set(null);
    this.regenResultado.set(null);
    if (!this.regenListo()) {
      this.regenSimulando.set(false);
      return;
    }
    this.regenSimulando.set(true);
    this.timerRegen = setTimeout(() => this.simularRegen(), 500);
  }

  simularRegen(): void {
    const ct = this.regenContrato;
    if (!ct) return;
    const clave = this.regenClaveActual();
    this.contratoService
      .regenerarCronograma(ct.id, { ...this.regenBase(), motivo: null, solo_simular: true })
      .subscribe({
        next: (r) => {
          if (clave !== this.regenClaveActual()) return; // llegó tarde
          this.regenResultado.set(r);
          this.regenClaveOk = clave;
          this.regenSimulando.set(false);
        },
        error: (err) => {
          if (clave !== this.regenClaveActual()) return;
          this.regenSimulando.set(false);
          const d = err?.error?.detail;
          this.regenError.set(typeof d === 'string' ? d : 'No se pudo simular el cronograma');
        },
      });
  }

  onRegenFrecuencia(): void {
    if (this.regenFrecuencia === 'personalizado' && this.regenCuotas.length === 0) {
      this.regenCuotas = [{ fecha: '', monto: null }];
    }
    if (this.regenFrecuencia !== 'personalizado' && !this.regenPlazo) {
      this.regenPlazo = this.mesesPorFrecuencia[this.regenFrecuencia] || 12;
    }
    this.programarRegen();
  }

  agregarCuotaRegen(): void {
    if (this.regenCuotas.length >= 60) return;
    this.regenCuotas = [...this.regenCuotas, { fecha: '', monto: null }];
    this.programarRegen();
  }

  quitarCuotaRegen(i: number): void {
    this.regenCuotas = this.regenCuotas.filter((_, k) => k !== i);
    this.programarRegen();
  }

  private sumarMesesIso(iso: string, n: number, finMes: boolean): string {
    const [y, mo, d] = iso.split('-').map(Number);
    const f = finMes
      ? new Date(y, mo - 1 + n + 1, 0)
      : new Date(y, mo - 1 + n, Math.min(d, new Date(y, mo + n, 0).getDate()));
    return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
  }

  generarCuotasRegen(): void {
    const n = Math.min(this.regenGenN ?? 0, 60);
    const cada = this.regenGenCada ?? 1;
    if (n <= 0 || cada <= 0) return;
    const t = new Date();
    const hoy = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    const base = this.regenFechaBase || hoy;
    this.regenCuotas = Array.from({ length: n }, (_, i) => ({
      fecha: this.sumarMesesIso(base, cada * (i + 1), this.regenGenFinMes),
      monto: null,
    }));
    this.programarRegen();
  }

  guardarRegen(): void {
    const ct = this.regenContrato;
    if (!ct || !this.regenVigente || this.regenMotivo.trim().length < 5) return;
    if (!confirm('Se reemplazará el cronograma de este contrato. Lo ya pagado se conserva como crédito. ¿Continuar?')) return;
    this.regenGuardando.set(true);
    this.regenError.set(null);
    this.contratoService
      .regenerarCronograma(ct.id, { ...this.regenBase(), motivo: this.regenMotivo.trim(), solo_simular: false })
      .subscribe({
        next: () => {
          this.regenGuardando.set(false);
          this.toastService.exito('Cronograma regenerado');
          this.cerrarRegenerar();
          this.cargarContratos(true);
          this.cargarCronograma(ct.id);
        },
        error: (err) => {
          this.regenGuardando.set(false);
          const d = err?.error?.detail;
          this.regenError.set(typeof d === 'string' ? d : 'No se pudo regenerar el cronograma');
        },
      });
  }

  // ---- Amortizar capital (solo contratos con interés) ----
  modalAmortAbierto = signal(false);
  cotizandoAmort = signal(false);
  cotizacion = signal<CotizacionAmortizacion | null>(null);
  private cotizacionClave = '';
  modalidadAmort: 'amortizar_cuota' | 'amortizar_plazo' = 'amortizar_cuota';
  montoAmort: number | null = null;

  toNum(v: unknown): number {
    return Number(v ?? 0);
  }

  /** ¿Ya hay una amortización esperando a Caja o Facturación? */
  amortizacionEnProceso(idContrato: number): boolean {
    return (this.pagosPorContrato()[idContrato] ?? []).some(
      (p) => p.tipo === 'amortizacion' && (p.estado === 'pendiente_caja' || p.estado === 'pendiente_facturacion')
    );
  }

  private claveAmort(): string {
    return `${this.montoAmort}|${this.fechaPago}|${this.modalidadAmort}`;
  }

  /** La cotización en pantalla corresponde a lo que está escrito ahora */
  get cotizacionVigente(): boolean {
    return !!this.cotizacion() && this.cotizacionClave === this.claveAmort();
  }

  abrirAmortizar(idContrato: number): void {
    this.contratoPagoId = idContrato;
    this.modalidadAmort = 'amortizar_cuota';
    this.montoAmort = null;
    this.cotizacion.set(null);
    this.cotizacionClave = '';
    this.fechaPago = new Date().toISOString().slice(0, 10);
    this.metodoPago = 'transferencia';
    this.numeroOperacion = '';
    this.observacionPago = '';
    this.archivoComprobante = null;
    this.errorPago.set(null);
    this.modalAmortAbierto.set(true);
  }

  cerrarModalAmort(): void {
    this.modalAmortAbierto.set(false);
  }

  /** Recalcula solo, medio segundo después de que el usuario deja de escribir */
  autoCotizarAmort(): void {
    clearTimeout(this.timerAmort);
    this.cotizacion.set(null);
    this.errorPago.set(null);
    if (!this.montoAmort || this.montoAmort <= 0 || !this.fechaPago) return;
    this.cotizandoAmort.set(true);
    this.timerAmort = setTimeout(() => this.cotizarAmort(), 500);
  }

  cotizarAmort(): void {
    if (!this.contratoPagoId || !this.montoAmort || this.montoAmort <= 0) {
      this.cotizandoAmort.set(false);
      return;
    }
    this.errorPago.set(null);
    this.cotizacion.set(null);
    this.cotizandoAmort.set(true);
    const clave = this.claveAmort();
    this.contratoService
      .cotizarAmortizacion(this.contratoPagoId, {
        monto: this.montoAmort,
        fecha_pago: this.fechaPago,
        modalidad: this.modalidadAmort,
      })
      .subscribe({
        next: (c) => {
          if (clave !== this.claveAmort()) return; // llegó tarde: ya hay otra cotización en camino
          this.cotizacion.set(c);
          this.cotizacionClave = clave;
          this.cotizandoAmort.set(false);
        },
        error: (err) => {
          if (clave !== this.claveAmort()) return;
          this.cotizandoAmort.set(false);
          this.errorPago.set(err?.error?.detail ?? 'No se pudo calcular la amortización');
        },
      });
  }

  guardarAmortizacion(): void {
    if (!this.contratoPagoId || !this.montoAmort || !this.cotizacionVigente) {
      this.errorPago.set('Calcula la amortización antes de confirmar');
      return;
    }
    if (!this.archivoComprobante) {
      this.errorPago.set('Debes adjuntar el comprobante de pago (imagen o PDF)');
      return;
    }
    this.guardandoPago.set(true);
    this.errorPago.set(null);

    const formData = new FormData();
    formData.append('archivo', this.archivoComprobante);

    this.contratoService.subirComprobante(formData).subscribe({
      next: (res) => {
        const payload: PagoCreate = {
          modalidad: this.modalidadAmort,
          monto: Math.round(this.montoAmort! * 100) / 100,
          fecha_pago: this.fechaPago,
          metodo_pago: this.metodoPago,
          numero_operacion: this.numeroOperacion || undefined,
          observacion: this.observacionPago || undefined,
          comprobante_url: res.url,
        };
        this.contratoService.registrarPago(this.contratoPagoId!, payload).subscribe({
          next: () => {
            this.guardandoPago.set(false);
            this.modalAmortAbierto.set(false);
            this.toastService.exito('Amortización enviada a Caja para su validación');
            this.cargarCronograma(this.contratoPagoId!);
          },
          error: (err) => {
            this.guardandoPago.set(false);
            this.errorPago.set(err?.error?.detail ?? 'Error al registrar la amortización');
          },
        });
      },
      error: (err) => {
        this.guardandoPago.set(false);
        this.errorPago.set(err?.error?.detail ?? 'Error al subir el comprobante');
      },
    });
  }


  // ---- Corregir fechas (vencimiento de cuota / fecha de pago) ----
  modalFechaAbierto = signal(false);
  fechaModo: 'cuota' | 'pago' = 'cuota';
  fechaIdContrato: number | null = null;
  fechaIdObjeto: number | null = null;
  fechaTitulo = '';
  fechaActual = '';
  fechaNueva = '';
  fechaMotivo = '';
  guardandoFecha = signal(false);
  errorFecha = signal<string | null>(null);

  private abrirModalFecha(modo: 'cuota' | 'pago', idContrato: number, idObjeto: number, titulo: string, actual: string): void {
    this.fechaModo = modo;
    this.fechaIdContrato = idContrato;
    this.fechaIdObjeto = idObjeto;
    this.fechaTitulo = titulo;
    this.fechaActual = String(actual ?? '').slice(0, 10);
    this.fechaNueva = this.fechaActual;
    this.fechaMotivo = '';
    this.errorFecha.set(null);
    this.modalFechaAbierto.set(true);
  }

  abrirCorregirFechaCuota(idContrato: number, c: CronogramaCuota): void {
    this.abrirModalFecha('cuota', idContrato, c.id, `Vencimiento de la cuota ${c.numero_cuota}`, c.fecha_pago_programada);
  }

  abrirCorregirFechaPago(idContrato: number, pago: PagoHistorial): void {
    this.abrirModalFecha('pago', idContrato, pago.id, `Fecha del pago de S/ ${Number(pago.monto).toFixed(2)}`, pago.fecha_pago);
  }

  cerrarFecha(): void {
    this.modalFechaAbierto.set(false);
  }

  guardarFecha(): void {
    if (!this.fechaIdContrato || !this.fechaIdObjeto) return;
    if (!this.fechaNueva || this.fechaNueva === this.fechaActual) {
      this.errorFecha.set('Elige una fecha distinta a la actual');
      return;
    }
    if ((this.fechaMotivo ?? '').trim().length < 10) {
      this.errorFecha.set('Escribe el motivo de la corrección (mínimo 10 caracteres)');
      return;
    }
    const idContrato = this.fechaIdContrato;
    const ruta =
      this.fechaModo === 'cuota'
        ? `/contratos/${idContrato}/cuotas/${this.fechaIdObjeto}/fecha`
        : `/contratos/${idContrato}/pagos/${this.fechaIdObjeto}/fecha-pago`;
    this.guardandoFecha.set(true);
    this.errorFecha.set(null);
    this.api
      .post<{ mensaje: string }>(ruta, { nueva_fecha: this.fechaNueva, motivo: this.fechaMotivo.trim() })
      .subscribe({
        next: (r) => {
          this.guardandoFecha.set(false);
          this.modalFechaAbierto.set(false);
          this.toastService.exito(r.mensaje);
          this.cargarCronograma(idContrato);
          this.cargarContratos(true);
        },
        error: (err) => {
          this.guardandoFecha.set(false);
          this.errorFecha.set(err?.error?.detail ?? 'No se pudo corregir la fecha');
        },
      });
  }

    // ---- Ajustar cuota (descuento por pronto pago) ----
  modalAjusteAbierto = signal(false);
  ajusteIdContrato: number | null = null;
  ajusteIdCuota: number | null = null;
  ajusteNuevoMonto: number | null = null;
  ajusteMotivo = '';
  guardandoAjuste = signal(false);
  errorAjuste = signal<string | null>(null);

  get puedeAjustarCuota(): boolean {
    const rol = this.auth.usuario()?.rol?.clave;
    return rol === 'admin' || rol === 'gerencia';
  }

  abrirAjusteCuota(idContrato: number): void {
    const pend = this.pendientesDe(idContrato);
    if (pend.length === 0) return;
    this.ajusteIdContrato = idContrato;
    this.ajusteIdCuota = pend[pend.length - 1].id; // por defecto la última (caso típico)
    this.ajusteNuevoMonto = null;
    this.ajusteMotivo = '';
    this.errorAjuste.set(null);
    this.modalAjusteAbierto.set(true);
  }

  cerrarAjusteCuota(): void {
    this.modalAjusteAbierto.set(false);
  }

  get cuotaAjuste(): CronogramaCuota | null {
    if (!this.ajusteIdContrato) return null;
    return this.pendientesDe(this.ajusteIdContrato).find((c) => c.id === this.ajusteIdCuota) ?? null;
  }

  get descuentoAjuste(): number {
    const c = this.cuotaAjuste;
    if (!c || this.ajusteNuevoMonto == null) return 0;
    return Math.round((Number(c.monto_cuota) - Number(this.ajusteNuevoMonto)) * 100) / 100;
  }

  guardarAjusteCuota(): void {
    const c = this.cuotaAjuste;
    if (!c || !this.ajusteIdContrato || this.ajusteNuevoMonto == null) return;
    if ((this.ajusteMotivo ?? '').trim().length < 10) {
      this.errorAjuste.set('Escribe el motivo del descuento (mínimo 10 caracteres)');
      return;
    }
    if (this.descuentoAjuste <= 0) {
      this.errorAjuste.set('El nuevo monto debe ser menor al monto actual de la cuota');
      return;
    }
    const idContrato = this.ajusteIdContrato;
    this.guardandoAjuste.set(true);
    this.errorAjuste.set(null);
    this.api
      .post<{ mensaje: string }>(`/contratos/${idContrato}/ajustar-cuota`, {
        id_cuota: c.id,
        nuevo_monto: this.ajusteNuevoMonto,
        motivo: this.ajusteMotivo.trim(),
      })
      .subscribe({
        next: (r) => {
          this.guardandoAjuste.set(false);
          this.modalAjusteAbierto.set(false);
          this.toastService.exito(r.mensaje);
          this.cargarCronograma(idContrato);
          this.cargarContratos(true);
        },
        error: (err) => {
          this.guardandoAjuste.set(false);
          this.errorAjuste.set(err?.error?.detail ?? 'No se pudo aplicar el descuento');
        },
      });
  }


    // ---- Cancelar el crédito (cualquier frecuencia) ----
  modalCancelAbierto = signal(false);
  cotizandoCancel = signal(false);
  cotizacionCancel = signal<CotizacionCancelacion | null>(null);
  private cancelClave = '';

  /** ¿Ya hay una cancelación esperando a Caja o Facturación? */
  cancelacionEnProceso(idContrato: number): boolean {
    return (this.pagosPorContrato()[idContrato] ?? []).some(
      (p) => p.tipo === 'cancelacion' && (p.estado === 'pendiente_caja' || p.estado === 'pendiente_facturacion')
    );
  }

  /** La liquidación en pantalla corresponde a la fecha escrita ahora */
  get cancelVigente(): boolean {
    return !!this.cotizacionCancel() && this.cancelClave === this.fechaPago;
  }

  abrirCancelar(idContrato: number): void {
    this.contratoPagoId = idContrato;
    this.cotizacionCancel.set(null);
    this.cancelClave = '';
    this.fechaPago = new Date().toISOString().slice(0, 10);
    this.metodoPago = 'transferencia';
    this.numeroOperacion = '';
    this.observacionPago = '';
    this.archivoComprobante = null;
    this.errorPago.set(null);
    this.modalCancelAbierto.set(true);
    this.cotizarCancel();
  }

  cerrarModalCancel(): void {
    this.modalCancelAbierto.set(false);
  }

  /** Recalcula solo al cambiar la fecha */
  autoCotizarCancel(): void {
    clearTimeout(this.timerCancel);
    this.cotizacionCancel.set(null);
    this.errorPago.set(null);
    if (!this.fechaPago) return;
    this.cotizandoCancel.set(true);
    this.timerCancel = setTimeout(() => this.cotizarCancel(), 400);
  }

  cotizarCancel(): void {
    if (!this.contratoPagoId || !this.fechaPago) {
      this.cotizandoCancel.set(false);
      return;
    }
    this.errorPago.set(null);
    this.cotizacionCancel.set(null);
    this.cotizandoCancel.set(true);
    const clave = this.fechaPago;
    this.contratoService.cotizarCancelacion(this.contratoPagoId, { fecha_pago: clave }).subscribe({
      next: (c) => {
        if (clave !== this.fechaPago) return; // llegó tarde: la fecha ya cambió
        this.cotizacionCancel.set(c);
        this.cancelClave = clave;
        this.cotizandoCancel.set(false);
      },
      error: (err) => {
        if (clave !== this.fechaPago) return;
        this.cotizandoCancel.set(false);
        this.errorPago.set(err?.error?.detail ?? 'No se pudo calcular la cancelación');
      },
    });
  }

  guardarCancelacion(): void {
    const cot = this.cotizacionCancel();
    if (!this.contratoPagoId || !cot || !this.cancelVigente) {
      this.errorPago.set('Calcula la liquidación antes de confirmar');
      return;
    }
    if (!this.archivoComprobante) {
      this.errorPago.set('Debes adjuntar el comprobante de pago (imagen o PDF)');
      return;
    }
    this.guardandoPago.set(true);
    this.errorPago.set(null);

    const formData = new FormData();
    formData.append('archivo', this.archivoComprobante);

    this.contratoService.subirComprobante(formData).subscribe({
      next: (res) => {
        const payload: PagoCreate = {
          modalidad: 'cancelar',
          monto: Math.round(this.toNum(cot.monto_total) * 100) / 100,
          fecha_pago: this.fechaPago,
          metodo_pago: this.metodoPago,
          numero_operacion: this.numeroOperacion || undefined,
          observacion: this.observacionPago || undefined,
          comprobante_url: res.url,
        };
        this.contratoService.registrarPago(this.contratoPagoId!, payload).subscribe({
          next: () => {
            this.guardandoPago.set(false);
            this.modalCancelAbierto.set(false);
            this.toastService.exito('Cancelación enviada a Caja para su validación');
            this.cargarCronograma(this.contratoPagoId!);
          },
          error: (err) => {
            this.guardandoPago.set(false);
            this.errorPago.set(err?.error?.detail ?? 'Error al registrar la cancelación');
          },
        });
      },
      error: (err) => {
        this.guardandoPago.set(false);
        this.errorPago.set(err?.error?.detail ?? 'Error al subir el comprobante');
      },
    });
  }

  async onArchivoSeleccionado(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    if (!file) {
      this.archivoComprobante = null;
      return;
    }

    const tiposPermitidos = ['image/jpeg', 'image/png', 'application/pdf'];
    if (!tiposPermitidos.includes(file.type)) {
      this.errorPago.set('Solo se permiten archivos JPG, PNG o PDF');
      this.archivoComprobante = null;
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      this.errorPago.set('El archivo no debe superar los 8MB');
      this.archivoComprobante = null;
      return;
    }

    this.errorPago.set(null);
    this.archivoComprobante = await comprimirImagen(file);
  }

  guardarPago(): void {
    if (!this.contratoPagoId || !this.cuotaSeleccionada || !this.montoPago || this.montoPago <= 0) {
      this.errorPago.set('Indica un monto válido');
      return;
    }
    if (!this.archivoComprobante) {
      this.errorPago.set('Debes adjuntar el comprobante de pago (imagen o PDF)');
      return;
    }

    this.guardandoPago.set(true);
    this.errorPago.set(null);

    const formData = new FormData();
    formData.append('archivo', this.archivoComprobante);

    this.contratoService.subirComprobante(formData).subscribe({
      next: (res) => {
        const payload: PagoCreate = {
          id_cuota: this.cuotaSeleccionada!.id,
          monto: this.montoPago!,
          fecha_pago: this.fechaPago,
          metodo_pago: this.metodoPago,
          numero_operacion: this.numeroOperacion || undefined,
          observacion: this.observacionPago || undefined,
          comprobante_url: res.url,
        };

        this.contratoService.registrarPago(this.contratoPagoId!, payload).subscribe({
          next: () => {
            this.guardandoPago.set(false);
            this.modalPagoAbierto.set(false);
            this.toastService.exito('Pago enviado a Caja para su validación');
            this.cargarCronograma(this.contratoPagoId!);
          },
          error: (err) => {
            this.guardandoPago.set(false);
            this.errorPago.set(err?.error?.detail ?? 'Error al registrar el pago');
          },
        });
      },
      error: (err) => {
        this.guardandoPago.set(false);
        this.errorPago.set(err?.error?.detail ?? 'Error al subir el comprobante');
      },
    });
  }

  

}