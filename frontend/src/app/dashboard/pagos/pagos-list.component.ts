import { CommonModule } from '@angular/common';
import { Component, HostListener, OnDestroy, OnInit, computed, effect, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Observable, Subscription } from 'rxjs';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { PagoService } from '../../core/services/pago.service';
import { PaginadorComponent } from '../../shared/paginador/paginador.component';
import { SocketService } from '../../core/services/socket.service';
import { ToastService } from '../../core/services/toast.service';
import { PagoCola, Proyecto } from '../../core/models';
import { comprimirImagen } from '../../core/utils/comprimir-imagen';



interface DocForm {
  tipo: string;
  numero: string;
  archivo_url: string;
  subiendo: boolean;
}

type TabPago = 'todos' | 'pendiente_caja' | 'pendiente_facturacion' | 'validado' | 'rechazado' | 'anulado';

@Component({
  selector: 'app-pagos-list',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginadorComponent],
  templateUrl: './pagos-list.component.html',
  styleUrl: './pagos-list.component.css',
})
export class PagosListComponent implements OnInit, OnDestroy {
  proyectos = signal<Proyecto[]>([]);
  idProyecto: number | null = null;
  /** Solo la página actual */
  pagos = signal<PagoCola[]>([]);
  total = signal(0);
  pagina = signal(1);
  porPagina = signal(20);
  refrescando = signal(false);
  conteo = signal<Record<string, number | undefined>>({ todos: 0 });
  cargando = signal(false);
  procesando = signal(false);
  tab = signal<TabPago>('todos');
  busqueda = signal('');

  pagoValidar = signal<PagoCola | null>(null);

  pagoRechazo = signal<PagoCola | null>(null);
  motivoRechazo = '';

  pagoComprobante = signal<PagoCola | null>(null);
  docsForm: DocForm[] = [];
  
  pagoDevolucion = signal<PagoCola | null>(null);
  devolucionForm = { numero_operacion: '', metodo_pago: 'Transferencia bancaria', voucher_url: '' };
  subiendoVoucherDev = signal(false);

  pagoCorreccion = signal<PagoCola | null>(null);
  modoCorreccion: 'comprobante' | 'voucher' = 'comprobante';
  correccionForm = { tipo: 'boleta', numero: '', archivo_url: '', metodo_pago: '', numero_operacion: '', motivo: '' };
  subiendoCorreccion = signal(false);
  pagoReversion = signal<PagoCola | null>(null);
  motivoReversion = '';

  private sub?: Subscription;

  tabs: { valor: TabPago; etiqueta: string }[] = [
    { valor: 'pendiente_caja', etiqueta: 'Pendientes de Caja' },
    { valor: 'pendiente_facturacion', etiqueta: 'Pendientes de Facturación' },
    { valor: 'validado', etiqueta: 'Aplicados' },
    { valor: 'rechazado', etiqueta: 'Rechazados' },
    { valor: 'anulado', etiqueta: 'Anulados' },
    { valor: 'todos', etiqueta: 'Todos' },
  ];

  /** El servidor ya filtró por pestaña y búsqueda: aquí solo está la página actual */
  filtrados = computed(() => this.pagos());

  private req?: Subscription;
  private timerFiltros: any;
  private efectoInicial = true;
  private ultimaBusqueda = '';

  /** Cambio de pestaña o búsqueda: recarga desde la página 1. Escribir espera 300 ms; el clic en pestaña es inmediato. */
  private readonly recargarAlFiltrar = effect(() => {
    const b = this.busqueda();
    this.tab();
    untracked(() => {
      if (this.efectoInicial) {
        this.efectoInicial = false;
        this.ultimaBusqueda = b;
        return;
      }
      clearTimeout(this.timerFiltros);
      const espera = b !== this.ultimaBusqueda ? 300 : 0;
      this.ultimaBusqueda = b;
      this.timerFiltros = setTimeout(() => {
        this.pagina.set(1);
        this.pedir(false);
      }, espera);
    });
  });

  constructor(
    private api: ApiService,
    private auth: AuthService,
    private pagoService: PagoService,
    private socket: SocketService,
    private toastService: ToastService
  ) {}

  get rol(): string {
    return this.auth.usuario()?.rol?.clave ?? '';
  }
  get puedeValidar(): boolean {
    return this.auth.puede('validar_pago') || this.auth.puede('validar_voucher');
  }
  get puedeFacturar(): boolean {
    return this.auth.puede('facturar_pago');
  }

    /** Separaciones se validan con "voucher"; pagos y devoluciones, con "pago" */
  puedeValidarFila(p: PagoCola): boolean {
    return p.origen === 'separacion' ? this.auth.puede('validar_voucher') : this.auth.puede('validar_pago');
  }

  @HostListener('document:keydown.escape')
  cerrarModales(): void {
    this.pagoReversion.set(null);
    if (this.procesando()) return;
    this.pagoValidar.set(null);
    this.pagoRechazo.set(null);
    this.pagoComprobante.set(null);
    this.pagoDevolucion.set(null);
    this.pagoCorreccion.set(null);
  }

  ngOnInit(): void {
    if (this.puedeValidar && !this.puedeFacturar) this.tab.set('pendiente_caja');
    if (this.puedeFacturar && !this.puedeValidar) this.tab.set('pendiente_facturacion');

    this.api.get<Proyecto[]>('/proyectos').subscribe((proyectos) => {
      this.proyectos.set(proyectos);
      if (proyectos.length > 0) {
        this.idProyecto = proyectos[0].id;
        this.cargar();
      }
    });

    this.socket.conectar();
    this.sub = this.socket.onEvento.subscribe((e) => {
      if (['pago:actualizado', 'contrato:pago_registrado', 'separacion:actualizada', 'socket:conectado'].includes(e.evento)) {
        this.refrescar();
        return;
      }
      const tipo = String((e.data as { tipo?: string })?.tipo ?? '');
      if (
        e.evento === 'notificacion:nueva' &&
        (tipo.startsWith('pago_') || tipo.startsWith('separacion_') || tipo.startsWith('devolucion_'))
      ) {
        this.refrescar();
      }
    });
  }

  private temporizador: ReturnType<typeof setTimeout> | null = null;

  /** Junta ráfagas de eventos (sala proyecto + empresa + notificación) en una sola recarga */
  private refrescar(): void {
    if (this.temporizador) clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => this.cargar(true), 300);
  }

  ngOnDestroy(): void {
    if (this.temporizador) clearTimeout(this.temporizador);
    this.sub?.unsubscribe();
    clearTimeout(this.timerFiltros);
    this.req?.unsubscribe();
  }

  /** Recarga. Si no es silenciosa, vuelve a la página 1 (cambio de proyecto). */
  cargar(silencioso = false): void {
    if (!this.idProyecto) return;
    if (!silencioso) this.pagina.set(1);
    this.pedir(silencioso);
  }

  irAPagina(n: number): void {
    this.pagina.set(n);
    this.pedir(false);
  }

  cambiarTamano(n: number): void {
    this.porPagina.set(n);
    this.pagina.set(1);
    this.pedir(false);
  }

  private pedir(silencioso: boolean): void {
    if (!this.idProyecto) return;
    if (!silencioso) {
      if (this.pagos().length === 0) this.cargando.set(true);
      else this.refrescando.set(true);
    }

    const params: Record<string, string | number> = {
      id_proyecto: this.idProyecto,
      tab: this.tab(),
      pagina: this.pagina(),
      por_pagina: this.porPagina(),
    };
    const q = this.busqueda().trim();
    if (q) params['q'] = q;

    this.req?.unsubscribe();
    this.req = this.pagoService.paginado(params).subscribe({
      next: (res) => {
        this.pagos.set(
          res.items.map((p) =>
            (p.origen as string) === 'devolucion_venta' ? { ...p, origen: 'devolucion' as const, de_venta: true } : p
          )
        );
        this.total.set(res.total);
        this.conteo.set(res.conteo);
        if (res.pagina !== this.pagina()) this.pagina.set(res.pagina);
        this.cargando.set(false);
        this.refrescando.set(false);
      },
      error: (err) => {
        this.cargando.set(false);
        this.refrescando.set(false);
        console.error('Error al cargar pagos', err);
        this.toastService.error(err?.error?.detail ?? 'No se pudieron cargar los pagos');
      },
    });
  }

  urlCompleta(relativa?: string): string | null {
    if (!relativa) return null;
    if (relativa.startsWith('http://') || relativa.startsWith('https://')) return relativa;
    return this.api.apiUrl + relativa;
  }

  private readonly MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

  /** "2026-07-31" -> "31 jul 2026". Es una fecha pura: no se convierte de zona horaria. */
  fechaCorta(f?: string | null): string {
    if (!f) return '—';
    const [y, m, d] = String(f).slice(0, 10).split('-');
    const mes = this.MESES[Number(m) - 1];
    return y && mes && d ? `${d} ${mes} ${y}` : String(f);
  }

  /** Momento exacto en hora de Lima, separado en fecha ("30 nov 2026") y hora ("12:55 p. m."). */
  momentoPartes(
    p: PagoCola,
    campo: 'created_at' | 'validado_at' | 'facturado_at'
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

  etiquetaFecha(p: PagoCola): string {
    if (p.origen === 'devolucion') return 'Solicitada el';
    if (p.origen === 'separacion') return 'Fecha de separación';
    return 'Fecha del pago';
  }

  ayudaFecha(p: PagoCola): string {
    if (p.origen === 'devolucion') return 'Fecha en que se solicitó la devolución';
    if (p.origen === 'separacion') return 'Fecha de inicio de la separación';
    return 'Fecha en que el cliente realizó el pago (la que figura en el voucher)';
  }

  /** Fecha y hora en Lima. El backend guarda UTC sin zona, por eso se le agrega la Z antes de convertir. */
  momento(p: PagoCola, campo: 'created_at' | 'validado_at' | 'facturado_at'): string {
    const v = (p as unknown as Record<string, string | null | undefined>)[campo];
    if (!v) return '—';
    const iso = /([zZ]|[+-]\d{2}:?\d{2})$/.test(v) ? v : v + 'Z';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('es-PE', {
      timeZone: 'America/Lima',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  claveFila(p: PagoCola): string {
    return `${p.de_venta ? 'devolucion_venta' : (p.origen ?? 'pago')}-${p.id}`;
  }

  private urlDevolucion(p: PagoCola): string {
    return p.de_venta ? `/ventas/devoluciones-pago/${p.id}` : `/separaciones/devoluciones/${p.id}`;
  }

  etiqueta(estado: string): string {
    const mapa: Record<string, string> = {
      pendiente_caja: 'Pendiente de Caja',
      pendiente_facturacion: 'Pendiente de Facturación',
      validado: 'Aplicado',
      rechazado: 'Rechazado',
      anulado: 'Anulado',
    };
    return mapa[estado] ?? estado;
  }

  claseConcepto(p: PagoCola): string {
    if (p.concepto === 'Inicial') return 'concepto-inicial';
    if (p.concepto === 'Pago al contado') return 'concepto-contado';
    return 'concepto-cuota';
  }

  subConcepto(p: PagoCola): string | null {
    if (p.origen === 'devolucion') return 'Se devuelve al cliente: Caja ejecuta y Facturación emite la nota de crédito';
    if (p.origen === 'separacion') return 'Separación de lote: al validarse el lote queda separado';
    if (p.concepto.includes('Cancelación')) return 'Liquida todo el crédito y cierra el contrato';
    if (p.concepto.includes('Amortización')) return 'Abono a capital: reescribe el cronograma';
    if (p.concepto === 'Inicial')
      return p.forma_pago === 'contado' ? 'Inicial de venta al contado: queda saldo por pagar' : 'Inicial de venta a crédito';
    if (p.concepto === 'Pago al contado') return 'Venta al contado';
    if (/^\d+° pago$/.test(p.concepto)) return 'Pago a cuenta del saldo de la venta al contado';
    if (p.concepto.startsWith('Cuotas ')) return 'Un solo depósito para varias cuotas';
    return null;
  }

  // ---- Caja ----

  confirmarValidar(): void {
    const p = this.pagoValidar();
    if (!p) return;
    this.pagoValidar.set(null);
    this.validar(p);
  }

  validar(p: PagoCola): void {
    this.procesando.set(true);
    const llamada: Observable<unknown> =
      p.origen === 'separacion'
        ? this.api.post<unknown>(`/separaciones/${p.id}/validar`, {})
        : this.pagoService.validar(p.id);
    llamada.subscribe({
      next: () => {
        this.procesando.set(false);
        this.toastService.exito(`${p.concepto} validado. Pasó a Facturación.`);
        this.cargar(true);
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo validar');
      },
    });
  }

  tipoMetodo(metodo?: string | null): 'yape' | 'plin' | 'deposito' | 'transferencia' | 'efectivo' | 'otro' {
    const m = (metodo ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (m.includes('yape')) return 'yape';
    if (m.includes('plin')) return 'plin';
    if (m.includes('deposito')) return 'deposito';
    if (m.includes('transferencia')) return 'transferencia';
    if (m.includes('efectivo')) return 'efectivo';
    return 'otro';
  }

  abrirRechazo(p: PagoCola): void {
    this.motivoRechazo = '';
    this.pagoRechazo.set(p);
  }

  confirmarRechazo(): void {
    const p = this.pagoRechazo();
    if (!p) return;
    const motivo = this.motivoRechazo.trim();
    if (!motivo) {
      this.toastService.error('Indica el motivo del rechazo');
      return;
    }
    this.procesando.set(true);
    // Según dónde esté el pago: Caja o Facturación
    const llamada: Observable<unknown> =
      p.origen === 'separacion'
        ? this.api.post<unknown>(
            `/separaciones/${p.id}/${p.estado === 'pendiente_facturacion' ? 'rechazar-facturacion' : 'rechazar'}`,
            { motivo }
          )
        : p.estado === 'pendiente_facturacion'
          ? this.pagoService.rechazarFacturacion(p.id, motivo)
          : this.pagoService.rechazar(p.id, motivo);
    llamada.subscribe({
      next: () => {
        this.procesando.set(false);
        this.pagoRechazo.set(null);
        this.toastService.exito('Pago rechazado. Se avisó al área de ventas para que lo corrija.');
        this.cargar(true);
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo rechazar el pago');
      },
    });
  }



    // ---- Devolución de separación (Caja) ----

  abrirDevolucion(p: PagoCola): void {
    this.devolucionForm = { numero_operacion: '', metodo_pago: 'Transferencia bancaria', voucher_url: '' };
    this.pagoDevolucion.set(p);
  }

  async onArchivoDevolucion(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    input.value = '';
    if (!archivo) return;
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(archivo.type)) {
      this.toastService.error('Formato no permitido (usa JPG, PNG o PDF)');
      return;
    }
    if (archivo.size > 8 * 1024 * 1024) {
      this.toastService.error('El archivo debe pesar menos de 8MB');
      return;
    }
    this.subiendoVoucherDev.set(true);
    const formData = new FormData();
    formData.append('archivo', await comprimirImagen(archivo));
    this.pagoService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.devolucionForm.voucher_url = res.url;
        this.subiendoVoucherDev.set(false);
      },
      error: (err) => {
        this.subiendoVoucherDev.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el voucher');
      },
    });
  }

  confirmarDevolucion(): void {
    const p = this.pagoDevolucion();
    if (!p) return;
    if (!this.devolucionForm.numero_operacion.trim() || !this.devolucionForm.voucher_url) {
      this.toastService.error('Indica el N° de operación y sube el voucher de la devolución');
      return;
    }
    this.procesando.set(true);
    this.api.post<unknown>(`${this.urlDevolucion(p)}/ejecutar`, this.devolucionForm).subscribe({
      next: () => {
        this.procesando.set(false);
        this.pagoDevolucion.set(null);
        this.toastService.exito('Devolución registrada.');
        this.cargar(true);
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo registrar la devolución');
      },
    });
  }


  // ---- Correcciones (Caja / Facturación) ----

  puedeCorregirComprobante(p: PagoCola): boolean {
    return this.puedeFacturar && p.estado === 'validado' && !!p.factura_numero;
  }

  puedeRevertirValidacion(p: PagoCola): boolean {
    return (
      this.puedeValidarFila(p) &&
      p.estado === 'pendiente_facturacion' &&
      !(p as { convertida?: boolean }).convertida &&
      !p.factura_numero
    );
  }

  abrirReversion(p: PagoCola): void {
    this.motivoReversion = '';
    this.pagoReversion.set(p);
  }

  confirmarReversion(): void {
    const p = this.pagoReversion();
    if (!p) return;
    const motivo = this.motivoReversion.trim();
    if (motivo.length < 5) {
      this.toastService.error('Indica el motivo (mínimo 5 caracteres)');
      return;
    }
    this.procesando.set(true);
    const url =
      p.origen === 'separacion'
        ? `/separaciones/${p.id}/revertir-validacion`
        : p.origen === 'devolucion'
          ? `${this.urlDevolucion(p)}/revertir-ejecucion`
          : `/pagos/${p.id}/revertir-validacion`;
    this.api.post<unknown>(url, { motivo }).subscribe({
      next: () => {
        this.procesando.set(false);
        this.pagoReversion.set(null);
        this.toastService.exito('Validación revertida. El pago volvió a Pendientes de Caja.');
        this.cargar(true);
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo revertir la validación');
      },
    });
  }

  puedeCorregirVoucher(p: PagoCola): boolean {
    return (
      this.puedeValidarFila(p) &&
      p.origen === 'devolucion' &&
      !!p.comprobante_url &&
      ['pendiente_facturacion', 'validado'].includes(p.estado)
    );
  }

  abrirCorreccion(p: PagoCola, modo: 'comprobante' | 'voucher'): void {
    this.modoCorreccion = modo;
    this.correccionForm = {
      tipo: 'boleta',
      numero: '',
      archivo_url: '',
      metodo_pago: modo === 'voucher' ? (p.metodo_pago ?? 'Transferencia bancaria') : '',
      numero_operacion: modo === 'voucher' ? (p.numero_operacion ?? '') : '',
      motivo: '',
    };
    if (modo === 'comprobante') {
      const docs = p.documentos?.length
        ? p.documentos
        : [{ tipo: p.factura_tipo ?? 'boleta', numero: p.factura_numero ?? '', archivo_url: p.factura_url ?? '' }];
      this.docsForm = docs.map((d) => ({
        tipo: d.tipo ?? 'boleta',
        numero: d.numero,
        archivo_url: d.archivo_url ?? '',
        subiendo: false,
      }));
    }
    this.pagoCorreccion.set(p);
  }

  async onArchivoCorreccion(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    input.value = '';
    if (!archivo) return;
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(archivo.type)) {
      this.toastService.error('Formato no permitido (usa JPG, PNG o PDF)');
      return;
    }
    if (archivo.size > 8 * 1024 * 1024) {
      this.toastService.error('El archivo debe pesar menos de 8MB');
      return;
    }
    this.subiendoCorreccion.set(true);
    const formData = new FormData();
    formData.append('archivo', await comprimirImagen(archivo));
    this.pagoService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.correccionForm.archivo_url = res.url;
        this.subiendoCorreccion.set(false);
      },
      error: (err) => {
        this.subiendoCorreccion.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el archivo');
      },
    });
  }

  confirmarCorreccion(): void {
    const p = this.pagoCorreccion();
    if (!p) return;
    const f = this.correccionForm;
    const motivo = f.motivo.trim();
    if (motivo.length < 5) {
      this.toastService.error('Indica el motivo de la corrección (mínimo 5 caracteres)');
      return;
    }

    let url: string;
    let body: Record<string, unknown>;
    if (this.modoCorreccion === 'voucher') {
      if (!f.numero_operacion.trim()) {
        this.toastService.error('El N° de operación no puede quedar vacío');
        return;
      }
      url = p.de_venta
        ? `${this.urlDevolucion(p)}/corregir-voucher`
        : `/pagos/corregir-devolucion/${p.id}/voucher`;
      body = {
        metodo_pago: f.metodo_pago,
        numero_operacion: f.numero_operacion.trim(),
        voucher_url: f.archivo_url || undefined,
        motivo,
      };
    } else {
      const docs = this.docsValidos();
      if (!docs) return;
      body = { documentos: docs, motivo };
      if (p.origen === 'devolucion') {
        url = p.de_venta
          ? `${this.urlDevolucion(p)}/corregir-nota-credito`
          : `/pagos/corregir-devolucion/${p.id}/nota-credito`;
      } else if (p.origen === 'separacion') {
        url = `/pagos/corregir-separacion/${p.id}/comprobante`;
      } else {
        url = `/pagos/${p.id}/corregir-comprobante`;
      }
    }

    this.procesando.set(true);
    this.api.post<unknown>(url, body).subscribe({
      next: () => {
        this.procesando.set(false);
        this.pagoCorreccion.set(null);
        this.toastService.exito('Corrección guardada y auditada. Se avisó a las áreas involucradas.');
        this.cargar(true);
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo guardar la corrección');
      },
    });
  }

  // ---- Facturación: varios documentos ----

  /** En devoluciones solo hay notas de crédito; en lo demás, boleta/factura/recibo */
  get docsSoloNota(): boolean {
    const p = this.pagoComprobante() ?? this.pagoCorreccion();
    return p?.origen === 'devolucion';
  }

  get subiendoDocs(): boolean {
    return this.docsForm.some((d) => d.subiendo);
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

  agregarDoc(): void {
    this.docsForm.push({
      tipo: this.docsSoloNota ? 'nota_credito' : 'boleta',
      numero: '',
      archivo_url: '',
      subiendo: false,
    });
  }

  quitarDoc(i: number): void {
    if (this.docsForm.length > 1) this.docsForm.splice(i, 1);
  }

  async onArchivoDoc(event: Event, i: number): Promise<void> {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    input.value = '';
    const fila = this.docsForm[i];
    if (!archivo || !fila) return;
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(archivo.type)) {
      this.toastService.error('Formato no permitido (usa JPG, PNG o PDF)');
      return;
    }
    if (archivo.size > 8 * 1024 * 1024) {
      this.toastService.error('El archivo debe pesar menos de 8MB');
      return;
    }
    fila.subiendo = true;
    const formData = new FormData();
    formData.append('archivo', await comprimirImagen(archivo));
    this.pagoService.subirArchivo(formData).subscribe({
      next: (res) => {
        fila.archivo_url = res.url;
        fila.subiendo = false;
      },
      error: (err) => {
        fila.subiendo = false;
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el archivo');
      },
    });
  }

  /** Valida la lista y la deja lista para enviar; null si algo falta */
  private docsValidos(): { tipo: string; numero: string; archivo_url: string }[] | null {
    if (this.subiendoDocs) {
      this.toastService.error('Espera a que termine la subida del archivo');
      return null;
    }
    const salida: { tipo: string; numero: string; archivo_url: string }[] = [];
    for (let i = 0; i < this.docsForm.length; i++) {
      const d = this.docsForm[i];
      const numero = d.numero.trim();
      if (!numero || !d.archivo_url) {
        this.toastService.error(`Documento ${i + 1}: indica el número y sube el archivo`);
        return null;
      }
      salida.push({ tipo: this.docsSoloNota ? 'nota_credito' : d.tipo, numero, archivo_url: d.archivo_url });
    }
    return salida;
  }

  abrirComprobante(p: PagoCola): void {
    this.docsForm = [
      { tipo: p.origen === 'devolucion' ? 'nota_credito' : 'boleta', numero: '', archivo_url: '', subiendo: false },
    ];
    this.pagoComprobante.set(p);
  }

  confirmarComprobante(): void {
    const p = this.pagoComprobante();
    if (!p) return;
    const docs = this.docsValidos();
    if (!docs) return;
    this.procesando.set(true);
    const llamada: Observable<unknown> =
      p.origen === 'devolucion'
        ? this.api.post<unknown>(`${this.urlDevolucion(p)}/nota-credito`, { documentos: docs })
        : p.origen === 'separacion'
          ? this.api.post<unknown>(`/separaciones/${p.id}/comprobante`, { documentos: docs })
          : this.pagoService.subirComprobante(p.id, { documentos: docs });
    llamada.subscribe({
      next: () => {
        this.procesando.set(false);
        this.pagoComprobante.set(null);
        if (p.origen === 'devolucion') {
          this.toastService.exito('Nota de crédito registrada. Devolución completada.');
          this.cargar(true);
          return;
        }
        if (p.origen === 'separacion') {
          this.toastService.exito('Comprobante registrado. La separación está vigente.');
          this.cargar(true);
          return;
        }
        this.toastService.exito(
          p.concepto.includes('Cancelación')
            ? 'Comprobante registrado. El crédito quedó cancelado.'
            : p.concepto.includes('Amortización')
              ? 'Comprobante registrado. El cronograma se actualizó con la amortización.'
              : p.concepto === 'Inicial' || p.concepto === 'Pago al contado'
                ? 'Comprobante registrado. El pago quedó aplicado al contrato.'
                : /^\d+° pago$/.test(p.concepto)
                  ? 'Comprobante registrado. El pago quedó aplicado al contrato.'
                  : 'Comprobante registrado. El pago ya se aplicó a la cuota.'
        );
        this.cargar(true);
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo registrar el comprobante');
      },
    });
  }
}