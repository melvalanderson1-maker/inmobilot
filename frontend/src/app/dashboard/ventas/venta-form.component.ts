import { DecimalPipe } from '@angular/common';
import { Component, HostListener, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, forkJoin } from 'rxjs';

import { SeparacionService } from '../../core/services/separacion.service';
import { ClienteService } from '../../core/services/cliente.service';
import { VentaService } from '../../core/services/venta.service';
import { ToastService } from '../../core/services/toast.service';
import { Separacion, FormaPago, Cliente, Lote, Proyecto, AutorizacionVenta, VentaClienteIn, VentaCreate, EvaluacionVenta } from '../../core/models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ClienteBuscadorComponent } from '../../shared/cliente-buscador/cliente-buscador.component';

import { ConyugeSugeridoComponent } from '../../shared/conyuge-sugerido/conyuge-sugerido.component';

import { BorradorService } from '../../core/services/borrador.service';
import { comprimirImagen } from '../../core/utils/comprimir-imagen';

type RolExtra = 'conyuge' | 'copropietario';
interface PagoPrevio {
  monto: number | null;
  fecha: string;
  numero_operacion: string;
  voucher_url: string;
}
interface CompradorExtra {
  cliente: Cliente;
  rol: RolExtra;
}


interface FilaSim {
  numero: number;
  fecha: string;
  capital: number; // capital vigente ANTES de amortizar
  amortizacion: number;
  interes: number;
  monto: number; // cuota
  ajustada: boolean;
  requiere_pago: boolean;
  pagoAnual: boolean; // última fila de cada año
  acumulado: number;  // INTERÉS ACUMULADO del Excel
  interesMes: number; // INTERES MENSUAL del Excel
}
interface Simulado {
  tea: number;
  financiar: number;
  cuota: number;
  filas: FilaSim[];
  anual: { fila: any; capitalAntes: number }[];
}

@Component({
  selector: 'app-venta-form',
  standalone: true,
  imports: [FormsModule, DecimalPipe, ClienteBuscadorComponent,ConyugeSugeridoComponent],
  templateUrl: './venta-form.component.html',
  styleUrl: './venta-form.component.css',
})
export class VentaFormComponent implements OnInit, OnDestroy {
  private readonly borrador = inject(BorradorService);
  private readonly separacionService = inject(SeparacionService);
  private readonly clienteService = inject(ClienteService);
  private readonly ventaService = inject(VentaService);
  private readonly toastService = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  readonly MAX_EXTRAS = 3; // titular + 3 = 4 compradores
  readonly plazosRapidos = [12, 24, 36, 48, 60];

  idSeparacion!: number;
  separacion = signal<Separacion | null>(null);
  cargando = signal(false);
  guardando = signal(false);
  subiendoVoucher = signal(false);
  error = signal<string | null>(null);

  formaPago: FormaPago = 'contado';
  precioTotal: number | null = null;
  /** true cuando el usuario cambió el precio a mano (ya no se reemplaza solo al cambiar la forma de pago) */
  precioEditado = false;
  fechaLimiteSaldo = '';

  pagosPrevios: PagoPrevio[] = [{ monto: null, fecha: '', numero_operacion: '', voucher_url: '' }];
  subiendoVoucherPago = signal<number | null>(null);

  datosCredito = {
    inicial_monto: null as number | null,
    fecha_deposito: '',
    numero_operacion: '',
    plazo_meses: 24,
    frecuencia_cuota: 'mensual',
    tasa_interes: 25,
    tea_financiamiento: null as number | null,
    observaciones: '',
    voucher_url: '',
  };

  frecuencias = [
    { valor: 'mensual', etiqueta: 'Mensual' },
    { valor: 'bimestral', etiqueta: 'Bimestral' },
    { valor: 'trimestral', etiqueta: 'Trimestral' },
    { valor: 'semestral', etiqueta: 'Semestral' },
    { valor: 'anual', etiqueta: 'Anual (con detalle mensual)' },
    { valor: 'unico', etiqueta: 'Pago único al vencimiento' },
    { valor: 'personalizado', etiqueta: 'Cronograma personalizado' },
  ];

  // ---- Cronograma personalizado ----
  cuotasPers: { fecha: string; monto: number | null }[] = [];
  genN = 4;
  genCada = 3;
  genFinMes = false; // true = cada cuota cae el último día del mes
  readonly opcionesCada = [1, 2, 3, 6, 12];

  // ---- Vista previa de reglas (la calcula el backend) ----
  evaluacion = signal<EvaluacionVenta | null>(null);
  errorEvaluacion = signal<string | null>(null);
  private timer: ReturnType<typeof setTimeout> | null = null;

  // ---- Compradores adicionales ----
  extras = signal<CompradorExtra[]>([]);
  agregando = signal(false);
  conyugeTitular = signal<{ nombres: string; apellidos: string; numero_documento: string } | null>(null);
  creandoConyuge = signal(false);

  /** Si no es null, el titular de la venta es este cliente (distinto al que separó) */
  titularAlterno = signal<Cliente | null>(null);
  /** Cómo figura en la venta quien separó cuando el titular es otro */
  separanteRol = signal<'ninguno' | RolExtra>('ninguno');
  cambiandoTitular = signal(false);
  private titularPendiente = false;

  titularId = computed(() => this.titularAlterno()?.id ?? this.separacion()?.id_cliente ?? 0);
  private separanteFigura = computed(() => !!this.titularAlterno() && this.separanteRol() !== 'ninguno');
  totalCompradores = computed(() => 1 + (this.separanteFigura() ? 1 : 0) + this.extras().length);
  idsExcluidos = computed(() => [
    this.titularId(),
    ...(this.separanteFigura() ? [this.separacion()?.id_cliente ?? 0] : []),
    ...this.extras().map((e) => e.cliente.id),
  ]);
  puedeAgregarMas = computed(() => this.totalCompradores() < 4);

  nombreCliente(c: any): string {
    if (!c) return '';
    return c.tipo_persona === 'juridica' ? (c.razon_social || c.nombres) : `${c.nombres} ${c.apellidos}`.trim();
  }
  get titularNombre(): string {
    return this.nombreCliente(this.titularAlterno() ?? this.separacion()?.cliente);
  }
  get titularDocumento(): string {
    const c: any = this.titularAlterno() ?? this.separacion()?.cliente;
    if (!c) return '';
    return c.tipo_persona === 'juridica' ? (c.ruc || c.numero_documento) : c.numero_documento;
  }
  get titularTelefono(): string {
    const c: any = this.titularAlterno() ?? this.separacion()?.cliente;
    return c?.telefono ?? '';
  }
  get titularRepresentante(): string {
    const c: any = this.titularAlterno() ?? this.separacion()?.cliente;
    return c?.tipo_persona === 'juridica' ? (c?.representante_legal ?? '') : '';
  }

  get documentosCompradores(): string[] {
    const separante = this.separacion()?.cliente;
    const figuraSeparante = !this.titularAlterno() || this.separanteRol() !== 'ninguno';
    return [
      figuraSeparante ? separante?.numero_documento : undefined,
      this.titularAlterno()?.numero_documento,
      ...this.extras().map((e) => e.cliente.numero_documento),
    ].filter(Boolean) as string[];
  }
  conyugeDisponible = computed(() => {
    const cy = this.conyugeTitular();
    if (!cy) return false;
    return !this.extras().some((e) => e.cliente.numero_documento === cy.numero_documento);
  });

  // ---- Precios de referencia (vienen del lote y de la separación) ----
  precios = computed(() => {
    const s = this.separacion();
    const l = s?.lote;
    // En una venta directa la "separación" es virtual (id 0): no hay nada pactado
    const directa = !s || s.id === 0;
    return {
      regular: this.positivo(l?.precio_total_base),
      contado: this.positivo(l?.precio_total_contado),
      financiado: this.positivo(l?.precio_total_financiado),
      // solo existe si hay una separación real con precio acordado
      pactado: directa ? null : this.positivo(s?.precio_descontado),
    };
  });


  // ---------------- VENTA DIRECTA (sin separación) ----------------
  directo = false;
  proyectos = signal<Proyecto[]>([]);
  idProyecto: number | null = null;
  lotesDirecto = signal<Lote[]>([]);
  idLoteDirecto: number | null = null;
  titularDirecto = signal<Cliente | null>(null);
  autorizaciones = signal<AutorizacionVenta[]>([]);
  private readonly CLAVE_SEL = 'venta-directa-sel';

  /** Borrador de venta directa encontrado al entrar: el usuario decide si lo retoma o lo descarta */
  borradorPendiente = signal<{
    idLote: number | null;
    idTitular: number | null;
    lote: string | null;
    titular: string | null;
  } | null>(null);

  /** Modal "tienes cambios sin guardar" */
  confirmarSalida = signal(false);

  /** Respuesta pendiente del guard de ruta (solo existe cuando el modal lo abrió el guard) */
  private resolverGuard: ((puedeSalir: boolean) => void) | null = null;

  /** true mientras se descarta: evita que el autoguardado reviva el borrador */
  private descartando = false;
  get puedeResolver(): boolean {
    return this.auth.puede('omitir_reglas_venta');
  }

  /** Aprobar o rechazar solicitudes: lo decide el panel de permisos */
  get puedeAprobar(): boolean {
    return this.auth.puede('aprobar_autorizacion');
  }

  /** Mismo flag que separacion-detalle y el backend (PERMITIR_EDITAR_TODO). Poner en false al terminar la carga histórica. */
  readonly permitirEditarTodo = true;

  /** Con carga histórica activa, admin/gerencia crean la venta sin pedir autorización,
   *  salvo que la última solicitud esté rechazada o pendiente */
  get omitirAutorizacion(): boolean {
    const ultima = this.ultimaAutorizacion;
    if (ultima === 'rechazada' || ultima === 'pendiente') return false;
    return this.permitirEditarTodo && this.puedeResolver;
  }

  /** Estado de la solicitud más reciente (el backend las devuelve de la más nueva a la más antigua) */
  get ultimaAutorizacion(): string | null {
    return this.autorizaciones()[0]?.estado ?? null;
  }

  get solicitudPendiente(): boolean {
    return this.requiereAutorizacion && this.ultimaAutorizacion === 'pendiente';
  }

  get textoBotonGuardar(): string {
    if (this.guardando()) return 'Procesando...';
    if (!this.requiereAutorizacion) return 'Iniciar venta';
    if (this.ultimaAutorizacion === 'pendiente') return 'Esperando respuesta de gerencia';
    if (this.ultimaAutorizacion === 'rechazada') return 'Volver a solicitar autorización';
    return 'Solicitar autorización';
  }
  private iniciarDirecto(): void {
    const idNuevo = Number(this.route.snapshot.queryParamMap.get('id_cliente')) || null;
    this.api.get<Proyecto[]>('/proyectos').subscribe((ps) => {
      this.proyectos.set(ps);
      const sel = this.borrador.leer<{ idProyecto: number | null; idLote: number | null; idTitular: number | null }>(this.CLAVE_SEL);
      this.idProyecto = sel?.idProyecto ?? ps[0]?.id ?? null;
      this.idLoteDirecto = sel?.idLote ?? null;
      if (!this.idProyecto) return;

      // Hay un borrador y NO venimos de crear un cliente: preguntar antes de entrar
      if ((sel?.idLote || sel?.idTitular) && !idNuevo) {
        this.borradorPendiente.set({ idLote: sel.idLote, idTitular: sel.idTitular, lote: null, titular: null });
        this.cargarLotesDirecto(() => {
          const l = this.lotesDirecto().find((x) => x.id === sel.idLote);
          this.borradorPendiente.update((b) => (b ? { ...b, lote: l?.codigo ?? null } : b));
        });
        if (sel.idTitular) {
          this.clienteService.obtener(sel.idTitular).subscribe((c) =>
            this.borradorPendiente.update((b) => (b ? { ...b, titular: `${c.nombres} ${c.apellidos}` } : b))
          );
        }
        return;
      }

      this.retomar(sel, idNuevo);
    });
  }

  /** Entra al formulario con la selección guardada (o con el cliente recién creado) */
  private retomar(
    sel: { idProyecto: number | null; idLote: number | null; idTitular: number | null } | null,
    idNuevo: number | null
  ): void {
    this.cargarLotesDirecto(() => {
      const idTit = sel?.idTitular ?? idNuevo;
      if (!idTit) return;
      this.clienteService.obtener(idTit).subscribe((c) => {
        this.titularDirecto.set(c);
        this.armarSeparacionVirtual();
        if (sel?.idTitular && idNuevo && idNuevo !== sel.idTitular) {
          this.clienteService.obtener(idNuevo).subscribe((x) => this.agregarComprador(x));
        }
      });
    });
  }

  /** Botón "Continuar donde quedé" */
  retomarBorrador(): void {
    this.borradorPendiente.set(null);
    const sel = this.borrador.leer<{ idProyecto: number | null; idLote: number | null; idTitular: number | null }>(this.CLAVE_SEL);
    this.retomar(sel, null);
  }

  /** Botón "Empezar una nueva": borra el borrador y deja la pantalla limpia */
  descartarBorradorInicial(): void {
    const bp = this.borradorPendiente();
    if (bp?.idLote) this.borrador.borrar(`venta-directa-${bp.idLote}`);
    this.borrador.borrar(this.CLAVE_SEL);
    this.idLoteDirecto = null;
    this.titularDirecto.set(null);
    this.borradorPendiente.set(null);
  }

  cargarLotesDirecto(despues?: () => void): void {
    if (!this.idProyecto) return;
    this.api.get<Lote[]>('/lotes', { id_proyecto: this.idProyecto }).subscribe((ls) => {
      this.lotesDirecto.set(ls);
      despues?.();
    });
  }

  onProyectoDirecto(): void {
    this.idLoteDirecto = null;
    this.lotesDirecto.set([]);
    this.cargarLotesDirecto();
    this.guardarSeleccion();
  }

  etiquetaLoteDirecto(l: Lote): string {
    return `${l.codigo} — ${l.ubicacion_lote || 'sin ubicación'} — ${l.estado}`;
  }

  elegirTitularDirecto(c: Cliente): void {
    this.titularDirecto.set(c);
    this.guardarSeleccion();
  }

  guardarSeleccion(): void {
    if (this.descartando) return;
    this.borrador.guardarYa(this.CLAVE_SEL, {
      idProyecto: this.idProyecto,
      idLote: this.idLoteDirecto,
      idTitular: this.titularDirecto()?.id ?? null,
    });
  }

  /** Arma una "separación" en memoria (sin guardarla) para reutilizar todo el formulario */
  armarSeparacionVirtual(): void {
    const lote = this.lotesDirecto().find((l) => l.id === this.idLoteDirecto);
    const cli = this.titularDirecto();
    if (!lote || !cli) {
      this.error.set('Elige el lote y el cliente titular');
      return;
    }
    this.error.set(null);
    const hoy = new Date().toISOString().slice(0, 10);
    this.separacion.set({
      id: 0,
      id_proyecto: lote.id_proyecto,
      id_lote: lote.id,
      id_cliente: cli.id,
      id_ejecutivo: 0,
      fecha_inicio: hoy,
      fecha_vencimiento: hoy,
      importe: 0,
      estado: 'convertida',
      dni_frente_url: '',
      voucher_url: '',
      created_at: hoy,
      comprobantes: [],
      devoluciones: [],
      cliente: {
        id: cli.id,
        numero_documento: cli.numero_documento,
        nombres: cli.nombres,
        apellidos: cli.apellidos,
        telefono: cli.telefono,
        tipo_persona: cli.tipo_persona,
        razon_social: cli.razon_social,
        ruc: cli.ruc,
        representante_legal: cli.representante_legal,
      },
      lote: {
        id: lote.id,
        codigo: lote.codigo,
        ubicacion_lote: lote.ubicacion_lote,
        perimetro: lote.perimetro,
        frontis: lote.frontis,
        sunarp_url: lote.sunarp_url ?? undefined,
        area_m2: lote.area_m2,
        partida_registral: lote.partida_registral,
        precio_total_base: lote.precio_total_base,
        precio_total_contado: lote.precio_total_contado,
        precio_total_financiado: lote.precio_total_financiado,
        estado: lote.estado,
      },
    } as Separacion);
    this.guardarSeleccion();
    this.precioTotal = this.precioSugerido();
    this.precioEditado = false;
    this.base = this.instantanea();
    this.restaurarBorrador();
    this.conyugeTitular.set(cli.conyuge ?? null);
    this.reevaluar();
    this.cargarAutorizaciones();
  }

  reiniciarDirecto(): void {
    this.salidaLibre = true;
    this.separacion.set(null);
    this.extras.set([]);
    this.evaluacion.set(null);
    this.autorizaciones.set([]);
    this.titularDirecto.set(null);
    this.guardarSeleccion();
    this.salidaLibre = false;
  }

  cargarAutorizaciones(): void {
    if (this.directo && !this.idLoteDirecto) return;
    const consulta = this.directo
      ? this.ventaService.listarAutorizacionesLote(this.idLoteDirecto!)
      : this.api.get<AutorizacionVenta[]>('/ventas/autorizaciones', { id_separacion: this.idSeparacion });
    consulta.subscribe((a) => {
      this.autorizaciones.set(a);
      this.cargarAprobada(a[0]);
    });
  }

  resolverAut(a: AutorizacionVenta, aprobar: boolean): void {
    this.ventaService.resolverAutorizacion(a.id, aprobar).subscribe({
      next: () => this.cargarAutorizaciones(),
      error: (err) => this.toastService.error(err?.error?.detail ?? 'No se pudo resolver'),
    });
  }

  crearAutorizada(a: AutorizacionVenta): void {
    this.guardando.set(true);
    this.ventaService.crearDesdeAutorizacion(a.id).subscribe({
      next: (venta) => {
        this.guardando.set(false);
        this.finalizarBorradores();
        this.toastService.exito('Venta creada con las condiciones autorizadas');
        this.router.navigate(['/dashboard/contratos/venta', venta.id]);
      },
      error: (err) => this.fallo(err, 'No se pudo crear la venta'),
    });
  }

  private evaluarServidor(p: VentaCreate) {
    return this.directo ? this.ventaService.evaluarDirecta(p) : this.ventaService.evaluar(this.idSeparacion, p);
  }

  private finalizarBorradores(): void {
    this.borrador.borrar(this.claveBorrador());
    if (this.directo) this.borrador.borrar(this.CLAVE_SEL);
    this.salidaLibre = true;
  }



  // ---------------- REVISIÓN DE AUTORIZACIÓN (venta directa) ----------------
  idRevision = signal(0);
  revision = signal<any>(null);
  errorRevision = signal<string | null>(null);
  private subRuta?: Subscription;
  private directoIniciado = false;

  ngOnInit(): void {
    const p = this.route.snapshot.paramMap.get('id');
    this.directo = !p;
    this.idSeparacion = Number(p) || 0;
    if (!this.directo) {
      this.cargar();
      return;
    }
    this.subRuta = this.route.queryParamMap.subscribe((q) => {
      const idAut = Number(q.get('autorizacion')) || 0;
      const idCorregir = Number(q.get('corregir')) || 0;
      this.idRevision.set(idAut);
      if (idAut) {
        this.cargarRevision(idAut);
        return;
      }
      this.revision.set(null);
      if (idCorregir) {
        this.directoIniciado = true;
        this.cargarDesdeSolicitud(idCorregir);
        return;
      }
      if (!this.directoIniciado) {
        this.directoIniciado = true;
        this.iniciarDirecto();
      } else {
        this.cargarAutorizaciones();
      }
      this.cargarSolicitudesAbiertas();
    });
  }

  // ---------------- SOLICITUDES GUARDADAS EN EL SERVIDOR ----------------
  solicitudes = signal<any[]>([]);
  aprobada = signal<any>(null);

  cargarSolicitudesAbiertas(): void {
    this.api.get<any[]>('/ventas/autorizaciones-abiertas').subscribe((l) => this.solicitudes.set(l));
  }

  abrirSolicitud(id: number): void {
    this.router.navigate(['/dashboard/ventas/nueva'], { queryParams: { autorizacion: id } });
  }

  /** Reconstruye el formulario con lo que se envió a gerencia (no depende del borrador local) */
  private cargarDesdeSolicitud(id: number): void {
    this.separacion.set(null);
    this.extras.set([]);
    this.evaluacion.set(null);
    this.borradorPendiente.set(null);
    this.api.get<Proyecto[]>('/proyectos').subscribe((ps) => this.proyectos.set(ps));
    this.api.get<any>(`/ventas/autorizaciones/${id}`).subscribe({
      next: (r) => {
        if (r.id_venta_lote) {
          this.router.navigate(['/dashboard/contratos/venta', r.id_venta_lote]);
          return;
        }
        const lista: any[] = r.propuesta.clientes ?? [];
        const titular = lista.find((c) => c.rol === 'titular') ?? lista[0];
        const otros = lista.filter((c) => c !== titular);
        this.idProyecto = r.id_proyecto;
        this.idLoteDirecto = r.id_lote;
        this.cargarLotesDirecto(() => {
          forkJoin([titular, ...otros].map((c) => this.clienteService.obtener(c.id_cliente))).subscribe((clientes) => {
            this.borrador.borrar(`venta-directa-${r.id_lote}`);
            this.titularDirecto.set(clientes[0]);
            this.armarSeparacionVirtual();
            this.aplicarPropuesta(
              r.propuesta,
              otros.map((o, i) => ({ cliente: clientes[i + 1], rol: o.rol as RolExtra }))
            );
            // Se limpia la URL para que al recargar no se pisen tus correcciones
            this.router.navigate(['/dashboard/ventas/nueva'], { replaceUrl: true });
          });
        });
      },
      error: (err) => this.toastService.error(err?.error?.detail ?? 'No se pudo cargar la solicitud'),
    });
  }

  private aplicarPropuesta(prop: any, extras: CompradorExtra[]): void {
    this.formaPago = prop.forma_pago;
    this.precioTotal = Number(prop.precio_total);
    this.precioEditado = true;
    this.extras.set(extras);
    this.fechaLimiteSaldo = prop.fecha_limite_saldo ?? '';
    if (prop.pagos_previos?.length) {
      this.pagosPrevios = prop.pagos_previos.map((x: any) => ({
        monto: Number(x.monto),
        fecha: x.fecha ?? '',
        numero_operacion: x.numero_operacion ?? '',
        voucher_url: x.voucher_url ?? '',
      }));
    }
    const dc = prop.datos_credito;
    if (dc) {
      this.datosCredito = {
        inicial_monto: Number(dc.inicial_monto),
        fecha_deposito: dc.fecha_deposito ?? '',
        numero_operacion: dc.numero_operacion ?? '',
        plazo_meses: Number(dc.plazo_meses) || 24,
        frecuencia_cuota: dc.frecuencia_cuota ?? 'mensual',
        tasa_interes: Number(dc.tasa_interes ?? 25),
        tea_financiamiento: dc.tea_financiamiento != null ? Number(dc.tea_financiamiento) : null,
        observaciones: dc.observaciones ?? '',
        voucher_url: dc.voucher_url ?? '',
      };
      this.cuotasPers = (dc.cuotas_personalizadas ?? []).map((c: any) => ({
        fecha: c.fecha,
        monto: c.monto != null ? Number(c.monto) : null,
      }));
      const largo = this.datosCredito.plazo_meses > 24;
      this.autoTea = largo ? this.TEA_LARGO : null;
      this.autoMora = largo ? this.MORA_LARGO : this.MORA_CORTO;
    }
    this.reevaluar();
    this.guardarBorrador(true);
  }

  private cargarAprobada(ultima?: AutorizacionVenta): void {
    if (ultima?.estado !== 'aprobada') {
      this.aprobada.set(null);
      return;
    }
    this.api.get<any>(`/ventas/autorizaciones/${ultima.id}`).subscribe((r) => this.aprobada.set(r));
  }

  private huella(p: any): string {
    const n = (v: any) => Number(v ?? 0);
    const t = (v: any) => v ?? '';
    const dc = p.forma_pago === 'credito' ? p.datos_credito : null;
    return JSON.stringify([
      p.forma_pago,
      n(p.precio_total),
      (p.clientes ?? []).map((c: any) => `${c.id_cliente}-${c.rol}`).sort(),
      dc
        ? [
            n(dc.inicial_monto), n(dc.plazo_meses), dc.frecuencia_cuota, n(dc.tea_financiamiento), n(dc.tasa_interes),
            t(dc.fecha_deposito), t(dc.numero_operacion), t(dc.voucher_url), t(dc.observaciones),
            (dc.cuotas_personalizadas ?? []).map((c: any) => `${c.fecha}-${n(c.monto)}`),
          ]
        : [
            t(p.fecha_limite_saldo),
            (p.pagos_previos ?? []).map((x: any) => `${x.fecha}-${n(x.monto)}-${t(x.numero_operacion)}-${t(x.voucher_url)}`),
          ],
    ]);
  }

  /** true si lo que está en pantalla es exactamente lo que gerencia aprobó */
  get coincideConAprobada(): boolean {
    const a = this.aprobada();
    const sep = this.separacion();
    if (!a || !sep || !a.puede_crear || a.id_venta_lote) return false;
    if (this.directo && a.id_lote !== sep.id_lote) return false;
    return this.huella(this.armarPayload(false)) === this.huella(a.propuesta);
  }

  ngOnDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
    this.subRuta?.unsubscribe();
  }

  cargarRevision(id: number): void {
    this.revision.set(null);
    this.errorRevision.set(null);
    this.api.get<any>(`/ventas/autorizaciones/${id}`).subscribe({
      next: (r) => {
        if (r.id_separacion) {
          this.router.navigate(['/dashboard/separaciones', r.id_separacion]);
          return;
        }
        this.revision.set(r);
      },
      error: (err) => this.errorRevision.set(err?.error?.detail ?? 'No se pudo cargar la solicitud'),
    });
  }

  resolverRevision(aprobar: boolean): void {
    const r = this.revision();
    if (!r) return;
    this.guardando.set(true);
    this.ventaService.resolverAutorizacion(r.id, aprobar).subscribe({
      next: () => {
        this.guardando.set(false);
        this.toastService.exito(aprobar ? 'Solicitud aprobada' : 'Solicitud rechazada');
        this.cargarRevision(r.id);
      },
      error: (err) => {
        this.guardando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo resolver');
      },
    });
  }

  crearDeRevision(): void {
    const r = this.revision();
    if (!r) return;
    this.guardando.set(true);
    this.ventaService.crearDesdeAutorizacion(r.id).subscribe({
      next: (venta) => {
        this.guardando.set(false);
        this.borrador.borrar(`venta-directa-${r.id_lote}`);
        const sel = this.borrador.leer<{ idLote: number | null }>(this.CLAVE_SEL);
        if (sel?.idLote === r.id_lote) this.borrador.borrar(this.CLAVE_SEL);
        this.salidaLibre = true;
        this.toastService.exito('Venta creada con las condiciones autorizadas');
        this.router.navigate(['/dashboard/contratos/venta', venta.id]);
      },
      error: (err) => {
        this.guardando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo crear la venta');
      },
    });
  }

  corregirSolicitud(): void {
    this.router.navigate(['/dashboard/ventas/nueva'], { queryParams: { corregir: this.revision().id } });
  }

  verVentaRevision(): void {
    const r = this.revision();
    this.router.navigate(['/dashboard/contratos/venta', r.id_venta_lote ?? r.id_venta]);
  }


  salirRevision(): void {
    this.router.navigate(['/dashboard/contratos']);
  }

  private positivo(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  }


    private base = '';
  private salidaLibre = false;

  private instantanea(): string {
    return JSON.stringify({
      f: this.formaPago,
      p: this.precioTotal,
      pp: this.pagosPrevios,
      fl: this.fechaLimiteSaldo,
      dc: this.datosCredito,
      cp: this.cuotasPers,
      e: this.extras().map((x) => x.cliente.id),
      t: this.titularAlterno()?.id ?? null,
      sr: this.separanteRol(),
      l: this.idLoteDirecto,
    });
  }

  tieneCambiosSinGuardar(): boolean {
    return !this.salidaLibre && this.base !== '' && this.instantanea() !== this.base;
  }

  @HostListener('window:beforeunload', ['$event'])
  avisarAlCerrar(e: BeforeUnloadEvent): void {
    if (this.tieneCambiosSinGuardar()) {
      e.preventDefault();
      e.returnValue = '';
    }
  }
  // ---- Borrador: se guarda solo y se recupera al recargar o volver ----

  private claveBorrador(): string {
    return this.directo ? `venta-directa-${this.idLoteDirecto}` : `venta-${this.idSeparacion}`;
  }

  guardarBorrador(ahora = false): void {
    if (this.descartando || this.cargando() || !this.separacion()) return;
    const datos = {
      formaPago: this.formaPago,
      precioTotal: this.precioTotal,
      precioEditado: this.precioEditado,
      pagosPrevios: this.pagosPrevios,
      fechaLimiteSaldo: this.fechaLimiteSaldo,
      datosCredito: this.datosCredito,
      cuotasPers: this.cuotasPers,
      extras: this.extras(),
      titularAlterno: this.titularAlterno(),
      separanteRol: this.separanteRol(),
      titularPendiente: this.titularPendiente,
    };
    if (ahora) this.borrador.guardarYa(this.claveBorrador(), datos);
    else this.borrador.guardar(this.claveBorrador(), datos);
  }

  private restaurarBorrador(): void {
    const b = this.borrador.leer<any>(this.claveBorrador());
    if (!b) return;
    this.formaPago = b.formaPago ?? this.formaPago;
    this.precioTotal = b.precioTotal ?? this.precioTotal;
    this.precioEditado = b.precioEditado ?? this.precioEditado;
    if (b.pagosPrevios?.length) this.pagosPrevios = b.pagosPrevios;
    this.fechaLimiteSaldo = b.fechaLimiteSaldo ?? this.fechaLimiteSaldo;
    if (b.datosCredito) this.datosCredito = { ...this.datosCredito, ...b.datosCredito };
    if (b.cuotasPers?.length) this.cuotasPers = b.cuotasPers;
    if (b.extras?.length) this.extras.set(b.extras);
    if (b.titularAlterno) {
      this.titularAlterno.set(b.titularAlterno);
      this.conyugeTitular.set(b.titularAlterno.conyuge ?? null);
    }
    this.separanteRol.set(b.separanteRol ?? 'ninguno');
    this.titularPendiente = !!b.titularPendiente;
    this.toastService.exito('Se recuperó un borrador sin guardar');
  }

  cargar(): void {
    this.cargando.set(true);
    this.separacionService.obtener(this.idSeparacion).subscribe({
      next: (res) => {
        this.separacion.set(res);
        if (res.tipo_pago) this.formaPago = res.tipo_pago;
        this.precioTotal = this.precioSugerido();
        this.precioEditado = false;
        this.base = this.instantanea();
        this.restaurarBorrador();
        this.cargando.set(false);
        this.reevaluar();
        this.cargarAutorizaciones();

        this.clienteService.obtener(res.id_cliente).subscribe((titular) => {
          if (!this.titularAlterno()) this.conyugeTitular.set(titular.conyuge ?? null);
        });

        const idNuevo = Number(this.route.snapshot.queryParamMap.get('id_cliente'));
        const comoTitular = this.titularPendiente;
        this.titularPendiente = false;
        if (idNuevo && idNuevo !== res.id_cliente) {
          this.clienteService.obtener(idNuevo).subscribe((c) => {
            if (comoTitular) this.elegirTitular(c);
            else this.agregarComprador(c);
          });
        }
      },
      error: () => this.cargando.set(false),
    });
  }

  // ---- Precio ----

  /** Precio que el sistema propone: el precio final pactado en la separación (descontado) */
  precioSugerido(): number | null { 
    const p = this.precios();
    return p.pactado ?? p.contado ?? p.financiado ?? p.regular;
  }

  get origenSugerido(): string {
    const p = this.precios();
    if (p.pactado !== null) return 'el precio final acordado en la separación';
    if (p.contado !== null) return 'el precio al contado de lista del lote';
    return 'el precio de lista del lote';
  }
  seleccionarForma(forma: FormaPago): void {
    if (this.formaPago === forma) return;
    this.formaPago = forma;
    this.reevaluar();
  }

  onPrecioManual(): void {
    this.precioEditado = true;
    this.reevaluar();
  }

  usarPrecio(valor: number | null): void {
    if (valor === null) return;
    this.precioTotal = valor;
    this.precioEditado = valor !== this.precioSugerido();
    this.reevaluar();
  }

  restablecerPrecio(): void {
    this.precioTotal = this.precioSugerido();
    this.precioEditado = false;
    this.reevaluar();
  }

  /** Descuento contra el precio regular del lote (negativo = por encima del regular) */
  get descuento(): number | null {
    const regular = this.precios().regular;
    if (!regular || !this.precioTotal) return null;
    return regular - this.precioTotal;
  }

  get descuentoPct(): number | null {
    const regular = this.precios().regular;
    const d = this.descuento;
    if (!regular || d === null) return null;
    return (d / regular) * 100;
  }

  get importeSeparado(): number {
    return Number(this.separacion()?.importe ?? 0);
  }

  // ---- Pagos previos (contado) ----

  get totalPagosPrevios(): number {
    return this.pagosPrevios.reduce((acc, p) => acc + (Number(p.monto) || 0), 0);
  }

  get saldoContado(): number | null {
    if (!this.precioTotal) return null;
    return Math.max(this.precioTotal - this.totalPagosPrevios, 0);
  }

  get pagosExcedenPrecio(): boolean {
    return !!this.precioTotal && this.totalPagosPrevios > this.precioTotal;
  }

  get pagoSeparacionAgregado(): boolean {
    const sep = this.separacion();
    if (!sep) return false;
    return this.pagosPrevios.some((p) => Number(p.monto) === this.importeSeparado && p.fecha === sep.fecha_inicio);
  }

  agregarPagoSeparacion(): void {
    const sep = this.separacion();
    if (!sep || this.pagoSeparacionAgregado) return;
    const fila: PagoPrevio = {
      monto: this.importeSeparado,
      fecha: sep.fecha_inicio,
      numero_operacion: (sep as any).voucher_numero ?? '',
      voucher_url: sep.voucher_url || '',
    };
    const vacia = this.pagosPrevios.findIndex((p) => !p.monto && !p.fecha);
    if (vacia >= 0) this.pagosPrevios[vacia] = fila;
    else this.pagosPrevios.push(fila);
  }

  agregarFilaPago(): void {
    this.pagosPrevios.push({ monto: null, fecha: '', numero_operacion: '', voucher_url: '' });
  }

  quitarFilaPago(index: number): void {
    this.pagosPrevios.splice(index, 1);
    if (this.pagosPrevios.length === 0) this.pagosPrevios.push({ monto: null, fecha: '', numero_operacion: '', voucher_url: '' });
  }


    async onVoucherPago(event: Event, index: number): Promise<void> {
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
    this.subiendoVoucherPago.set(index);
    const formData = new FormData();
    formData.append('archivo', await comprimirImagen(archivo));
    this.ventaService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.pagosPrevios[index].voucher_url = res.url;
        this.subiendoVoucherPago.set(null);
        this.guardarBorrador();
      },
      error: (err) => {
        this.subiendoVoucherPago.set(null);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el voucher');
      },
    });
  }

  quitarVoucherPago(index: number): void {
    this.pagosPrevios[index].voucher_url = '';
  }

  // ---- Reglas ----

  get plazoTexto(): string {
    const m = Number(this.datosCredito.plazo_meses) || 0;
    if (m <= 0) return '';
    if (m % 12 === 0) return `${m / 12} año${m / 12 === 1 ? '' : 's'}`;
    return m > 12 ? `${Math.floor(m / 12)} año(s) y ${m % 12} mes(es)` : `${m} mes(es)`;
  }

  setPlazo(meses: number): void {
    this.datosCredito.plazo_meses = meses;
    this.reevaluar();
  }

  /** true cuando el usuario eligió "Anual (con detalle mensual)" */
  get esAnual(): boolean {
    return this.datosCredito.frecuencia_cuota === 'anual';
  }

  /** Botones rápidos: en anual llegan hasta 10 años; en las demás, hasta 60 meses */
  get plazosRapidosVista(): number[] {
    return this.esAnual ? [12, 24, 36, 48, 60, 72, 84, 96, 108, 120] : this.plazosRapidos;
  }

  /** Plazo expresado en años (solo para la frecuencia anual) */
  get plazoAnios(): number | null {
    const m = Number(this.datosCredito.plazo_meses) || 0;
    return m > 0 ? Math.round((m / 12) * 100) / 100 : null;
  }

  setPlazoAnios(anios: number | null): void {
    const a = Math.max(Math.round(Number(anios) || 0), 0);
    this.datosCredito.plazo_meses = a * 12;
    this.reevaluar();
  }

  // ---- Valores automáticos según el plazo (más de 24 meses = método del Excel Gruselva) ----
  readonly TEA_LARGO = 20.98;   // TEA cuando el plazo supera 24 meses
  readonly MORA_CORTO = 25;     // mora (% anual) hasta 24 meses
  readonly MORA_LARGO = 40;     // mora (% anual) con más de 24 meses (pie del Excel)
  private autoTea: number | null = null;
  private autoMora = 25;


  /** Pone TEA, mora y frecuencia según el plazo, sin pisar lo que el usuario escribió a mano */
  private aplicarDefectos(): void {
    if (this.esPersonalizado) return;
    const dc = this.datosCredito;
    const largo = Number(dc.plazo_meses) > 24;
    const nuevaTea = largo ? this.TEA_LARGO : null;
    const nuevaMora = largo ? this.MORA_LARGO : this.MORA_CORTO;

    if (dc.tea_financiamiento === this.autoTea) dc.tea_financiamiento = nuevaTea;
    if (Number(dc.tasa_interes) === this.autoMora) dc.tasa_interes = nuevaMora;
    this.autoTea = nuevaTea;
    this.autoMora = nuevaMora;
    // La frecuencia ya NO se cambia sola: la elige el usuario.
  }

  reevaluar(): void {
    this.aplicarDefectos();
    this.simulado.set(null); // el cronograma lo calcula SOLO el backend (una única fuente de verdad)
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.evaluarAhora(), 350);
  }

  private armarPayload(paraEvaluar: boolean): VentaCreate {
    const sep = this.separacion()!;
    const alt = this.titularAlterno();
    const clientes: VentaClienteIn[] = alt
      ? [
          { id_cliente: alt.id, rol: 'titular' },
          ...(this.separanteRol() !== 'ninguno'
            ? [{ id_cliente: sep.id_cliente, rol: this.separanteRol() as RolExtra }]
            : []),
        ]
      : [{ id_cliente: sep.id_cliente, rol: 'titular' }];
    clientes.push(...this.extras().map((e) => ({ id_cliente: e.cliente.id, rol: e.rol })));
    const dc = this.datosCredito;
    const hoy = new Date().toISOString().slice(0, 10);
    const pagosValidos = this.pagosPrevios.filter((p) => p.monto && p.fecha);

    return {
      id_lote: this.directo ? sep.id_lote : undefined,
      forma_pago: this.formaPago,
      precio_total: this.precioTotal ?? 0,
      clientes,
      pagos_previos: this.formaPago === 'contado' ? (pagosValidos as any) : undefined,
      fecha_limite_saldo: 
        this.formaPago === 'contado' && (this.saldoContado ?? 0) > 0 ? this.fechaLimiteSaldo || undefined : undefined,
      datos_credito:
        this.formaPago === 'credito' && dc.inicial_monto
          ? {
              inicial_monto: dc.inicial_monto,
              fecha_deposito: dc.fecha_deposito || (paraEvaluar ? hoy : ''),
              numero_operacion: dc.numero_operacion || (paraEvaluar ? '-' : ''),
              plazo_meses: Number(dc.plazo_meses) || 24,
              frecuencia_cuota: this.frecuenciaEfectiva,
              tasa_interes: dc.tasa_interes,
              tea_financiamiento:
                (this.esPersonalizado || Number(dc.plazo_meses) > 24) && dc.tea_financiamiento != null
                  ? dc.tea_financiamiento
                  : undefined,
              observaciones: dc.observaciones || undefined,
              voucher_url: dc.voucher_url || undefined,
              cuotas_personalizadas: this.esPersonalizado ? this.cuotasValidas() : undefined,
            }
          : undefined,
    };
  }

  private evaluarAhora(): void {
    if (!this.separacion() || !this.precioTotal || this.precioTotal <= 0) {
      this.evaluacion.set(null);
      return;
    }
    if (this.formaPago === 'credito' && !this.datosCredito.inicial_monto) {
      this.evaluacion.set(null);
      return;
    }
    if (this.formaPago === 'credito' && this.esPersonalizado) {
      if (this.cuotasIncompletas > 0) {
        this.evaluacion.set(null);
        this.errorEvaluacion.set(this.avisoCuotasIncompletas);
        return;
      }
      if (this.cuotasValidas().length === 0) {
        this.evaluacion.set(null);
        return;
      }
    }
    this.evaluarServidor(this.armarPayload(true)).subscribe({
      next: (r) => {
        this.evaluacion.set(r);
        this.errorEvaluacion.set(null);
      },
      error: (err) => {
        this.evaluacion.set(null);
        const detalle = err?.error?.detail;
        const mensaje =
          typeof detalle === 'string'
            ? detalle
            : Array.isArray(detalle)
              ? detalle.map((d: any) => d?.msg ?? '').filter(Boolean).join('. ')
              : 'No se pudo calcular el cronograma. Revisa la respuesta del request evaluar en la pestaña Network.';
        this.errorEvaluacion.set(mensaje);
      },
    });
  }

  get requiereAutorizacion(): boolean {
    return !!this.evaluacion()?.requiere_autorizacion && !this.omitirAutorizacion && !this.coincideConAprobada;
  }

  // ---- Cronograma simulado (método de la hoja Excel: cuota mensual, interés por días reales) ----
  simulado = signal<Simulado | null>(null);

  private r2(n: number): number {
    return Math.round(n * 100) / 100;
  }



  /** Filas normalizadas: local si hay simulación, si no las del backend */
  get filasSimuladas(): FilaSim[] {
    const s = this.simulado();
    if (s) return s.filas;
    const ev: any = this.evaluacion();
    if (!ev) return [];
    const raw: any[] = ev.cronograma_mensual?.length ? ev.cronograma_mensual : (ev.cronograma ?? []);
    return raw.map((f, i) => {
      const paga = f.requiere_pago !== false;
      return {
        numero: f.numero,
        fecha: f.fecha,
        capital: !paga ? Number(f.capital) : i > 0 ? Number(raw[i - 1].capital) : Number(ev.monto_financiar),
        amortizacion: ev.cronograma_mensual?.length && paga
          ? this.r2(Number(f.monto) - Number(f.acumulado ?? 0))
          : Number(f.amortizacion),
        interes: Number(paga ? (f.acumulado ?? f.interes) : f.interes),
        acumulado: Number(f.acumulado ?? 0),
        interesMes: Number(f.interes ?? 0),
        monto: Number(f.monto),
        ajustada: !!f.ajustada,
        requiere_pago: paga,
        pagoAnual: paga,
      };
    });
  }

  /** TOTALES como en la hoja */
  get totalesSimulados(): { amortizacion: number; interes: number; cuota: number } {
    const s = this.simulado();
    if (s) {
      return {
        amortizacion: this.r2(s.filas.reduce((a, f) => a + f.amortizacion, 0)),
        interes: this.r2(s.filas.reduce((a, f) => a + f.interes, 0)),
        cuota: this.r2(s.filas.reduce((a, f) => a + f.monto, 0)),
      };
    }
    const ev: any = this.evaluacion();
    const cuota = this.filasSimuladas.filter((f) => f.requiere_pago).reduce((acc, f) => acc + f.monto, 0);
    const financiado = Number(ev?.monto_financiar ?? 0);
    const interes = ev?.interes_total != null ? this.r2(Number(ev.interes_total)) : this.r2(cuota - financiado);
    return { amortizacion: financiado, interes, cuota: this.r2(financiado + interes) };
  }

  get financiarMostrado(): number {
    const s = this.simulado();
    return s ? s.financiar : Number((this.evaluacion() as any)?.monto_financiar ?? 0);
  }
  get cuotaMostrada(): number {
    const s = this.simulado();
    return s ? s.cuota : Number((this.evaluacion() as any)?.cuota_estimada ?? 0);
  }
  get pagosMostrados(): number {
    const s = this.simulado();
    return s ? s.filas.length : Number((this.evaluacion() as any)?.numero_cuotas ?? 0);
  }
  fmtFecha(f: string): string {
    const [y, m, d] = String(f).slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }

  // ---- Libro de pagos: 30 filas en la página izquierda y 31 en la derecha ----
  readonly FILAS_IZQ = 30;
  readonly FILAS_DER = 31;
  spread = signal(0);

  get filasPorLibro(): number {
    return this.FILAS_IZQ + this.FILAS_DER;
  }

  get totalSpreads(): number {
    return Math.max(Math.ceil(this.filasSimuladas.length / this.filasPorLibro), 1);
  }

  get spreadActual(): number {
    return Math.min(this.spread(), this.totalSpreads - 1);
  }

  private tramo(desde: number, hasta: number): { fila: any; idx: number; capital: number }[] {
    return this.filasSimuladas
      .slice(desde, hasta)
      .map((fila, k) => ({ fila, idx: desde + k, capital: fila.capital }));
  }

  get paginas(): { fila: any; idx: number; capital: number }[][] {
    const o = this.spreadActual * this.filasPorLibro;
    return [this.tramo(o, o + this.FILAS_IZQ), this.tramo(o + this.FILAS_IZQ, o + this.filasPorLibro)];
  }

  rango(p: { fila: any }[]): string {
    return p.length ? `${p[0].fila.numero} a ${p[p.length - 1].fila.numero}` : '';
  }

  irSpread(n: number): void {
    this.spread.set(Math.min(Math.max(n, 0), this.totalSpreads - 1));
  }

  get hayCronograma(): boolean {
    return this.filasSimuladas.length > 0;
  }

  /** Los pagos del cronograma anual (hoja "cronograma anual" del Excel). Vacío si la frecuencia no es anual */
  get filasAnuales(): { fila: any; capitalAntes: number }[] {
    const s = this.simulado();
    if (s) return s.anual;
    const ev: any = this.evaluacion();
    if (!ev?.cronograma_mensual?.length) return [];
    const pagos: any[] = ev.cronograma ?? [];
    return pagos.map((fila, i) => ({
      fila,
      capitalAntes: i > 0 ? Number(pagos[i - 1].capital) : Number(fila.capital) + Number(fila.amortizacion),
    }));
  }

  /** Se resaltan las fechas de pago anual (cada 12 filas) */
  get resaltarPagos(): boolean {
    return !!this.simulado() || this.filasSimuladas.some((f) => f.requiere_pago === false);
  }

  get teaAplicada(): number {
    const s = this.simulado();
    return s ? s.tea : Number((this.evaluacion() as any)?.tea_aplicable ?? 0);
  }

  /** TEM = (1+TEA)^(1/12) - 1, igual que el Excel */
  get temAplicada(): number {
    return (Math.pow(1 + this.teaAplicada / 100, 1 / 12) - 1) * 100;
  }

  get plazoInvalidoAnual(): boolean {
    const p = Number(this.datosCredito.plazo_meses) || 0;
    return this.datosCredito.frecuencia_cuota === 'anual' && p > 0 && p % 12 !== 0;
  }

  get plazoSugeridoAnual(): number {
    return Math.max(12, Math.round((Number(this.datosCredito.plazo_meses) || 12) / 12) * 12);
  }

  ajustarPlazoAnual(): void {
    this.setPlazo(this.plazoSugeridoAnual);
  }

  /** Motivo por el que todavía no hay cronograma en pantalla */
  get razonSinCronograma(): string {
    const err = this.errorEvaluacion();
    if (err) return err;
    if (!this.precioTotal || this.precioTotal <= 0) return 'Indica el precio total de la venta.';
    if (!this.datosCredito.inicial_monto) return 'Ingresa el monto de la inicial para calcular el cronograma.';
    if (this.esPersonalizado && this.cuotasValidas().length === 0) return 'Agrega al menos una cuota con fecha.';
    return 'Calculando el cronograma...';
  }

  // ---- Cronograma personalizado ----

  get esPersonalizado(): boolean {
    return this.datosCredito.frecuencia_cuota === 'personalizado';
  }

  /** La frecuencia es la que elige el usuario (mensual, anual con detalle mensual, etc.) */
  get frecuenciaEfectiva(): string {
    return this.datosCredito.frecuencia_cuota;
  }

  get totalSimulado(): number {
    return (this.evaluacion()?.cronograma ?? []).reduce((acc, c) => acc + Number(c.monto), 0);
  }

  onFrecuenciaCambiada(): void {
    if (this.esPersonalizado && this.cuotasPers.length === 0) this.generarCuotas();
    // Al pasar a anual, el plazo debe ser múltiplo de 12 meses: se ajusta solo (30 -> 36)
    if (this.esAnual && this.plazoInvalidoAnual) this.datosCredito.plazo_meses = this.plazoSugeridoAnual;
    this.reevaluar();
  }

  private aISO(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /** Crea N filas con fecha cada X meses a partir de la fecha de inicio. Sin monto: el sistema lo calcula. */
  generarCuotas(): void {
    const dep = this.datosCredito.fecha_deposito;
    if (!dep) {
      this.error.set('Primero indica una fecha de inicio de intereses válida (abril, junio, septiembre y noviembre tienen 30 días: el 31 no existe).');
      this.irA('vf-pago');
      return;
    }
    this.error.set(null);

    const [y0, m0, d0] = dep.split('-').map(Number);
    const n = Math.min(Math.max(Number(this.genN) || 1, 1), 60);
    const cada = Number(this.genCada) || 1;

    const filas: { fecha: string; monto: number | null }[] = [];
    for (let i = 1; i <= n; i++) {
      const idx = (m0 - 1) + i * cada;
      const y = y0 + Math.floor(idx / 12);
      const mes = idx % 12;
      const ultimoDia = new Date(y, mes + 1, 0).getDate();
      const dia = this.genFinMes ? ultimoDia : Math.min(d0, ultimoDia);
      filas.push({ fecha: this.aISO(new Date(y, mes, dia)), monto: null });
    }
    this.cuotasPers = filas;
    this.reevaluar();
  }

  agregarCuota(): void {
    this.cuotasPers.push({ fecha: '', monto: null });
  }

  quitarCuota(i: number): void {
    this.cuotasPers.splice(i, 1);
    this.reevaluar();
  }

  /** Filas con fecha, ordenadas, listas para enviar al servidor */
  cuotasValidas(): { fecha: string; monto: number | null }[] {
    return this.cuotasPers
      .filter((c) => !!c.fecha)
      .map((c) => ({ fecha: c.fecha, monto: c.monto && Number(c.monto) > 0 ? Number(c.monto) : null }))
      .sort((a, b) => a.fecha.localeCompare(b.fecha));
  }

    /** Filas con fecha vacía o inválida (ej. 31/04): antes se descartaban en silencio */
  get cuotasIncompletas(): number {
    return this.cuotasPers.filter((c) => !c.fecha).length;
  }

  get avisoCuotasIncompletas(): string | null {
    const n = this.cuotasIncompletas;
    if (!n || !this.esPersonalizado) return null;
    return `Hay ${n} cuota(s) con fecha vacía o inválida (por ejemplo 31/04 no existe). Corrígelas o quítalas: no se incluirán en el cronograma.`;
  }

  // ---- Estado de los pasos (para el indicador de progreso) ----

  get pasoPrecioOk(): boolean {
    return !!this.precioTotal && this.precioTotal > 0;
  }

  get pasoPagoOk(): boolean {
    if (this.formaPago === 'contado') {
      const filas = this.pagosPrevios.filter((p) => p.monto && p.fecha);
      const saldoOk = !(this.saldoContado && this.saldoContado > 0) || !!this.fechaLimiteSaldo;
      return filas.length > 0 && filas.every((p) => !!p.voucher_url) && !this.pagosExcedenPrecio && saldoOk;
    }
    const dc = this.datosCredito;
    const plazoOk = this.esPersonalizado
      ? this.cuotasValidas().length > 0 && this.cuotasIncompletas === 0
      : !!dc.plazo_meses && dc.plazo_meses >= 1;
    return !!dc.inicial_monto && !!dc.fecha_deposito && !!dc.numero_operacion.trim() && !!dc.voucher_url && plazoOk;
  }
  irA(id: string): void {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- Compradores adicionales ----

  agregarComprador(c: Cliente, rol: RolExtra = 'copropietario'): void {
    if (c.id === this.titularId()) {
      this.toastService.error('Ese cliente ya es el comprador titular');
      return;
    }
    // Quien separó y ahora no es titular: se le asigna el rol en lugar de duplicarlo
    if (this.titularAlterno() && c.id === this.separacion()?.id_cliente) {
      if (this.separanteRol() !== 'ninguno') {
        this.toastService.error('Ese cliente ya está agregado');
        return;
      }
      this.onSeparanteRol(rol);
      this.agregando.set(false);
      return;
    }
    if (this.extras().some((e) => e.cliente.id === c.id)) {
      this.toastService.error('Ese cliente ya está agregado');
      return;
    }
    if (this.totalCompradores() >= 4) {
      this.toastService.error('Una venta admite como máximo 4 compradores');
      return;
    }
    this.extras.update((lista) => [...lista, { cliente: c, rol }]);
    this.agregando.set(false);
  }

  /** Pone a otro cliente (familiar, empresa, etc.) como titular de la venta */
  elegirTitular(c: Cliente): void {
    const sep = this.separacion();
    if (!sep) return;
    this.cambiandoTitular.set(false);
    if (c.id === sep.id_cliente) {
      this.restablecerTitular();
      return;
    }
    this.extras.update((l) => l.filter((e) => e.cliente.id !== c.id));
    this.titularAlterno.set(c);
    this.conyugeTitular.set(c.conyuge ?? null);
    this.reevaluar();
    this.guardarBorrador(true);
  }

  /** Vuelve a dejar como titular a quien separó */
  restablecerTitular(): void {
    this.titularAlterno.set(null);
    this.separanteRol.set('ninguno');
    this.cambiandoTitular.set(false);
    const sep = this.separacion();
    if (sep) {
      this.clienteService.obtener(sep.id_cliente).subscribe((t) => this.conyugeTitular.set(t.conyuge ?? null));
    }
    this.reevaluar();
    this.guardarBorrador(true);
  }

  /** Convierte a un comprador adicional en titular (el titular anterior pasa a copropietario si ya era otro) */
  hacerTitular(idCliente: number): void {
    const e = this.extras().find((x) => x.cliente.id === idCliente);
    if (!e) return;
    const previo = this.titularAlterno();
    this.extras.update((l) => l.filter((x) => x.cliente.id !== idCliente));
    if (previo) this.extras.update((l) => [...l, { cliente: previo, rol: 'copropietario' }]);
    this.titularAlterno.set(e.cliente);
    this.conyugeTitular.set(e.cliente.conyuge ?? null);
    this.reevaluar();
    this.guardarBorrador(true);
  }

  onSeparanteRol(valor: 'ninguno' | RolExtra): void {
    if (valor !== 'ninguno' && 1 + this.extras().length >= 4) {
      this.toastService.error('Una venta admite como máximo 4 compradores');
      return;
    }
    this.separanteRol.set(valor);
    this.reevaluar();
    this.guardarBorrador(true);
  }

  /** Crear un cliente nuevo (ej. la empresa) y que al volver quede como titular */
  crearNuevoTitular(texto: string): void {
    this.titularPendiente = true;
    this.irACrearCliente(texto);
  }

  quitarComprador(idCliente: number): void {
    this.extras.update((lista) => lista.filter((e) => e.cliente.id !== idCliente));
  }

  cambiarRol(idCliente: number, rol: RolExtra): void {
    this.extras.update((lista) => lista.map((e) => (e.cliente.id === idCliente ? { ...e, rol } : e)));
  }

  irACrearCliente(texto: string): void {
    this.salidaLibre = true;
    this.guardarBorrador();
    const esNumero = /^\d{6,}$/.test(texto);
    this.router.navigate(['/dashboard/clientes/nuevo'], {
      queryParams: {
        ...(esNumero ? { documento: texto } : {}),
        returnTo: this.directo ? '/dashboard/ventas/nueva' : `/dashboard/separaciones/${this.idSeparacion}/iniciar-venta`,
      },
    });
  }

  usarConyuge(): void {
    const sep = this.separacion();
    if (!sep) return;
    this.creandoConyuge.set(true);
    this.clienteService.conyugeComoCliente(this.titularId()).subscribe({
      next: (c) => {
        this.creandoConyuge.set(false);
        this.agregarComprador(c, 'conyuge');
      },
      error: (err) => {
        this.creandoConyuge.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo cargar al cónyuge');
      },
    });
  }

  // ---- Voucher de la inicial (se inserta en el Contrato Preparatorio) ----

  async onVoucherInicial(event: Event): Promise<void> {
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
    this.subiendoVoucher.set(true);
    const formData = new FormData();
    formData.append('archivo', await comprimirImagen(archivo));
    this.ventaService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.datosCredito.voucher_url = res.url;
        this.guardarBorrador();
        this.subiendoVoucher.set(false);
      },
      error: (err) => {
        this.subiendoVoucher.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el voucher');
      },
    });
  }

  quitarVoucher(): void {
    this.datosCredito.voucher_url = '';
  }

  // ---- Guardar ----

  mensajeFaltante(): string | null {
    if (!this.precioTotal || this.precioTotal <= 0) return 'Indica el precio total de la venta';
    if (this.formaPago === 'contado') {
      const filas = this.pagosPrevios.filter((p) => p.monto && p.fecha);
      if (filas.length === 0) return 'Registra al menos un pago con su fecha y voucher';
      if (filas.some((p) => !p.voucher_url)) return 'Sube el voucher de cada pago registrado';
      if (this.pagosExcedenPrecio) return 'Los pagos registrados superan el precio total de la venta';
      if ((this.saldoContado ?? 0) > 0 && !this.fechaLimiteSaldo) return 'Indica la fecha límite para pagar el saldo restante';
    }
    if (this.formaPago === 'credito') {
      const dc = this.datosCredito;
      if (!dc.inicial_monto || !dc.fecha_deposito || !dc.numero_operacion.trim()) {
        return 'Completa la inicial, la fecha de inicio de intereses y el N° de operación del crédito';
      }
      if (!dc.voucher_url) return 'Sube el voucher del depósito de la inicial';
      if (this.esPersonalizado) {
        if (this.cuotasIncompletas > 0) return this.avisoCuotasIncompletas;
        if (this.cuotasValidas().length === 0) return 'Agrega al menos una cuota con fecha al cronograma personalizado';
      } else if (!dc.plazo_meses || dc.plazo_meses < 1) {
        return 'Indica el plazo en meses';
      }
    }
    return null;
  }

  guardar(): void {
    const faltante = this.mensajeFaltante();
    if (faltante) {
      this.error.set(faltante);
      this.irA('vf-inicio');
      return;
    }
    if (!this.separacion()) return;

    this.error.set(null);
    if (this.coincideConAprobada) {
      this.crearAutorizada(this.aprobada());
      return;
    }
    this.guardando.set(true);

    // Se evalúa de nuevo en el servidor para no depender de una vista previa desactualizada
    this.evaluarServidor(this.armarPayload(false)).subscribe({
      next: (ev) => (ev.requiere_autorizacion && !this.omitirAutorizacion ? this.pedirAutorizacion() : this.crear()),
      error: (err) => this.fallo(err, 'No se pudo validar las condiciones'),
    });
  }

  private crear(): void {
    const payload = this.armarPayload(false);
    const llamada = this.directo
      ? this.ventaService.crearDirecta(payload)
      : this.ventaService.crearDesdeSeparacion(this.idSeparacion, payload);
    llamada.subscribe({
      next: (venta) => {
        this.guardando.set(false);
        this.finalizarBorradores();
        this.toastService.exito('Venta iniciada correctamente');
        this.router.navigate(['/dashboard/contratos/venta', venta.id]);
      },
      error: (err) => this.fallo(err, 'No se pudo iniciar la venta'),
    });
  }

  private pedirAutorizacion(): void {
    const payload = this.armarPayload(false);
    if (this.directo) {
      this.ventaService.solicitarAutorizacionDirecta(payload).subscribe({
        next: () => {
          this.guardando.set(false);
          this.toastService.exito('Solicitud enviada a gerencia. Cuando la apruebe, créala desde esta pantalla.');
          this.cargarAutorizaciones();
        },
        error: (err) => this.fallo(err, 'No se pudo solicitar la autorización'),
      });
      return;
    }
    this.ventaService.solicitarAutorizacion(this.idSeparacion, payload).subscribe({
      next: () => {
        this.guardando.set(false);
        this.finalizarBorradores();
        this.toastService.exito('Solicitud enviada a gerencia. Te avisaremos cuando la resuelva.');
        this.router.navigate(['/dashboard/separaciones', this.idSeparacion]);
      },
      error: (err) => this.fallo(err, 'No se pudo solicitar la autorización'),
    });
  }

  private fallo(err: any, porDefecto: string): void {
    this.guardando.set(false);
    const detalle = err?.error?.detail;
    const mensaje = typeof detalle === 'string' ? detalle : porDefecto;
    this.error.set(mensaje);
    this.toastService.error(mensaje);
    this.irA('vf-inicio');
  }

  cancelar(): void {
    // Con cambios: preguntar qué hacer con el borrador
    if (this.separacion() && this.tieneCambiosSinGuardar()) {
      this.confirmarSalida.set(true);
      return;
    }
    // Sin cambios: salir limpio, sin dejar borrador fantasma
    this.descartarTodo();
    this.irSalida();
  }

  /** Lo llama el guard de ruta: abre el modal y espera la decisión */
  confirmarSalidaGuard(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.resolverGuard = resolve;
      this.confirmarSalida.set(true);
    });
  }

  resolverSalida(accion: 'seguir' | 'guardar' | 'descartar'): void {
    this.confirmarSalida.set(false);
    const respuestaGuard = this.resolverGuard;
    this.resolverGuard = null;

    if (accion === 'seguir') {
      respuestaGuard?.(false); // el guard cancela la navegación y te quedas aquí
      return;
    }

    if (accion === 'guardar') {
      if (this.directo) this.guardarSeleccion();
      this.guardarBorrador(true);
    } else {
      this.descartarTodo();
    }

    this.salidaLibre = true; // para que el guard no vuelva a preguntar
    if (respuestaGuard) respuestaGuard(true); // continúa hacia donde ibas (menú, atrás, etc.)
    else this.irSalida(); // venías del botón Volver/Cancelar
  }

  private descartarTodo(): void {
    this.descartando = true;
    if (this.separacion()) this.borrador.borrar(this.claveBorrador());
    if (this.directo) this.borrador.borrar(this.CLAVE_SEL);
  }

  private irSalida(): void {
    this.salidaLibre = true;
    this.router.navigate(this.directo ? ['/dashboard/contratos'] : ['/dashboard/separaciones', this.idSeparacion]);
  }
}