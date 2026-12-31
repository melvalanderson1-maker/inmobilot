import { DecimalPipe, TitleCasePipe } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';

import { VentaService } from '../../core/services/venta.service';
import { SocketService } from '../../core/services/socket.service';
import { ToastService } from '../../core/services/toast.service';
import { ContratoService } from '../../core/services/contrato.service';
import { ClienteService } from '../../core/services/cliente.service';

import { AuthService } from '../../core/services/auth.service';
import { ClienteBuscadorComponent } from '../../shared/cliente-buscador/cliente-buscador.component';


import { ConyugeSugeridoComponent } from '../../shared/conyuge-sugerido/conyuge-sugerido.component';
import { Venta, DocumentoUbicacion, DocumentoUbicacionCreate, CronogramaCuota, Pago, Cliente, Contrato ,ResumenDesistimiento} from '../../core/models';

type EstadoPaso = 'hecho' | 'actual' | 'pendiente';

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


interface DocTramite {
  tipo: string;
  etiqueta: string;
  actual: DocumentoUbicacion | null;
  historial: DocumentoUbicacion[];
}

@Component({
  selector: 'app-venta-detalle',
  standalone: true,
  imports: [FormsModule, DecimalPipe, TitleCasePipe, ClienteBuscadorComponent,ConyugeSugeridoComponent],
  templateUrl: './venta-detalle.component.html',
  styleUrl: './venta-detalle.component.css',
})
export class VentaDetalleComponent implements OnInit, OnDestroy {
  private readonly ventaService = inject(VentaService);
  private readonly contratoService = inject(ContratoService);
  private readonly clienteService = inject(ClienteService);
  private readonly socket = inject(SocketService);
  private readonly toastService = inject(ToastService);

  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  private suscripcionSocket?: Subscription;

  venta = signal<Venta | null>(null);
  cronograma = signal<CronogramaCuota[]>([]);
  pagos = signal<Pago[]>([]);
  cargando = signal(false);
  procesando = signal(false);

  mostrarDesistir = signal(false);

  mostrarIntercambio = signal(false);
  idVentaOtra: number | null = null;
  motivoIntercambio = '';
  candidatasIntercambio = signal<Contrato[]>([]);
  cargandoCandidatas = signal(false);

  /** Venta elegida en la lista, con sus compradores y precio */
  get otraSeleccionada(): Contrato | null {
    return this.candidatasIntercambio().find((c) => c.id_venta === this.idVentaOtra) ?? null;
  }

  etiquetaCandidata(c: Contrato): string {
    const titular = c.clientes?.[0];
    const nombre = titular ? (titular.nombre || `${titular.nombres} ${titular.apellidos}`) : 'Sin comprador';
    return `Lote ${c.lote?.codigo ?? '—'} · ${nombre} · Venta n.º ${c.id_venta}`;
  }
  motivoDesistir = '';
  resumenDev = signal<ResumenDesistimiento | null>(null);
  anulacionUrl = signal('');
  subiendoAnulacion = signal(false);
  idVenta!: number;

  mostrarUbicacion = signal(false);
  ubicacionForm: DocumentoUbicacionCreate = {
    tipo_documento: 'minuta',
    ubicacion: 'notaria',
    estado_tramite: 'en_proceso',
  };

  subiendoFirmado = signal(false);
  subiendoManual = signal(false);

  subiendoLegal = signal<'escritura' | 'titulo' | null>(null);

  mostrarComprador = signal(false);
  rolNuevoComprador: 'conyuge' | 'copropietario' = 'copropietario';
  clienteElegido: Cliente | null = null;
  idsCompradores = computed(() => (this.venta()?.clientes ?? []).map((c) => c.id_cliente));
    readonly estadosTramite = [
    { valor: 'pendiente', etiqueta: 'Pendiente' },
    { valor: 'en_proceso', etiqueta: 'En proceso' },
    { valor: 'concretado', etiqueta: 'Concretado' },
  ];

  /** Quién firma por la empresa en el documento que se va a generar */
  firmante = signal<'gerente' | 'apoderado'>('gerente');

    /** Pestaña visible del cronograma */
  vistaCrono = signal<'pagos' | 'mensual'>('pagos');

  // ---------- Datos derivados ----------

  /** Línea de tiempo: cada paso se marca según el documento realmente subido */
  pasos = computed<{ etiqueta: string; estado: EstadoPaso }[]>(() => {
    const v = this.venta();
    if (!v) return [];
    const fin = v.estado === 'finalizada';
    const hechos = [
      true,
      !!v.documento_generado_url || fin,
      !!v.documento_firmado_url || fin,
      !!v.escritura_url || v.estado === 'escriturada' || fin,
      !!v.titulo_url || fin,
      fin,
    ];
    const etiquetas = ['Iniciada', 'Documento generado', 'Documento firmado', 'Escriturada', 'Titulada', 'Finalizada'];
    const actual = hechos.findIndex((h) => !h);
    return etiquetas.map((etiqueta, i) => ({
      etiqueta,
      estado: (hechos[i] ? 'hecho' : i === actual ? 'actual' : 'pendiente') as EstadoPaso,
    }));
  });

  
  anulada = computed(() => {
    const e = this.venta()?.estado;
    return e === 'cancelada' || e === 'anulada';
  });


    /** Solo admin y gerencia; no en ventas ya cerradas */
  /** Desistir e intercambiar: permiso del panel; no en ventas ya cerradas */
  puedeDesistir = computed(() => {
    const v = this.venta();
    if (!v) return false;
    return this.auth.puede('aprobar_autorizacion') && !['cancelada', 'anulada', 'escriturada', 'finalizada'].includes(v.estado);
  });

    /** Mismas condiciones que el backend: sin documento firmado y venta abierta */
  compradoresEditables = computed(() => {
    const v = this.venta();
    if (!v) return false;
    return !v.documento_firmado_url && !['cancelada', 'anulada', 'escriturada', 'finalizada'].includes(v.estado);
  });

  /** Agregar se permite aunque el documento esté firmado (pide motivo); solo se bloquea en ventas cerradas */
  puedeAgregarComprador = computed(() => {
    const v = this.venta();
    if (!v || v.clientes.length >= 4) return false;
    if (['cancelada', 'anulada', 'finalizada'].includes(v.estado)) return false;
    if (v.estado === 'escriturada') {
      return this.auth.puede('modificar_venta_firmada');
    }
    return true;
  });

  requiereAdenda = computed(() => !!this.venta()?.documento_firmado_url || this.venta()?.estado === 'escriturada');
  motivoComprador = '';

  // ---- Cambio de titular ----
  mostrarTitular = signal(false);
  nuevoTitular: Cliente | null = null;
  titularAnterior: 'quitar' | 'copropietario' | 'conyuge' = 'quitar';
  motivoTitular = '';

  titularActual = computed(() => this.venta()?.clientes.find((c) => c.rol === 'titular') ?? null);
  idsExcluirTitular = computed(() => {
    const t = this.titularActual();
    return t ? [t.id_cliente] : [];
  });

  /** Igual que el backend: tras el documento firmado o la escritura solo admin/gerencia */
  puedeCambiarTitular = computed(() => {
    const v = this.venta();
    if (!v || ['cancelada', 'anulada', 'finalizada'].includes(v.estado)) return false;
    if (v.documento_firmado_url || v.estado === 'escriturada') {
      return this.auth.puede('modificar_venta_firmada');
    }
    return true;
  });

  /** El cliente elegido ya figura en la venta (por ejemplo, el cónyuge): se promueve a titular */
  get nuevoYaEsComprador(): boolean {
    const n = this.nuevoTitular;
    return !!n && (this.venta()?.clientes ?? []).some((c) => c.id_cliente === n.id);
  }

  /** El documento generado (sin firmar) se borra al cambiar el titular */
  get documentoSeReinicia(): boolean {
    const v = this.venta();
    return !!v?.documento_generado_url && !v.documento_firmado_url;
  }

  /** Un renglón por documento; "actual" = el último registro de ese documento */
  documentos = computed<DocTramite[]>(() => {
    const v = this.venta();
    if (!v) return [];
    const base = v.forma_pago === 'contado' ? 'minuta' : 'contrato_preparatorio';
    const ordenadas = [...(v.ubicaciones ?? [])].sort(
      (a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || b.id - a.id
    );
    return [base, 'escritura', 'titulo'].map((tipo) => {
      const historial = ordenadas.filter((u) => u.tipo_documento === tipo);
      return { tipo, etiqueta: this.etiquetaTipoDocumento(tipo), actual: historial[0] ?? null, historial };
    });
  });

  pagosPrevios = computed(() => (this.venta()?.pagos_previos ?? []).map((p) => ({ monto: Number(p.monto), fecha: p.fecha })));

  /** Contado: cuenta solo lo ya validado por Caja y Facturación; antes de tener pagos, lo registrado en la venta */
  totalPagado = computed(() => {
    const v = this.venta();
    if (v?.forma_pago === 'contado' && this.pagos().length > 0) {
      return this.pagos()
        .filter((p) => p.estado === 'validado')
        .reduce((acc, p) => acc + Number(p.monto), 0);
    }
    return this.pagosPrevios().reduce((acc, p) => acc + p.monto, 0);
  });

  saldo = computed(() => {
    const v = this.venta();
    if (!v) return 0;
    return Math.max(Number(v.precio_total) - this.totalPagado(), 0);
  });

  porcentajePagado = computed(() => {
    const v = this.venta();
    const total = Number(v?.precio_total ?? 0);
    if (!total) return 0;
    return Math.min(Math.round((this.totalPagado() / total) * 100), 100);
  });

  plazoMeses = computed<number | null>(() => {
    const dc: any = this.venta()?.datos_credito;
    if (!dc) return null;
    if (dc.frecuencia_cuota === 'personalizado' && dc.cuotas_personalizadas?.length) {
      const [y1, m1, d1] = String(dc.fecha_deposito ?? '').slice(0, 10).split('-').map(Number);
      const ultima = dc.cuotas_personalizadas.map((c: any) => String(c.fecha).slice(0, 10)).sort().pop() as string;
      const [y2, m2, d2] = ultima.split('-').map(Number);
      if (y1 && y2) return Math.max((y2 - y1) * 12 + (m2 - m1) + (d2 > d1 ? 1 : 0), 1);
    }

    // Plazo REAL: meses entre el pago de la inicial y la última cuota del cronograma vigente.
    // (El valor guardado al crear la venta puede haber quedado desactualizado si luego se
    // corrigieron fechas o se regeneró el cronograma.)
    const fechasCuotas = this.cronogramaPagos()
      .map((c) => String(c.fecha_pago_programada ?? '').slice(0, 10))
      .filter((f) => f.length === 10)
      .sort();
    // La fecha de referencia es la del pago real de la inicial (validado); si aún no hay, la guardada en la venta
    const fechaInicial =
      this.pagos()
        .filter((p) => p.tipo === 'inicial' && p.estado === 'validado')
        .map((p) => String(p.fecha_pago).slice(0, 10))
        .sort()[0] ?? String(dc.fecha_deposito ?? '').slice(0, 10);
    const [y1, m1] = fechaInicial.split('-').map(Number);
    if (fechasCuotas.length && y1 && m1) {
      const [y2, m2] = fechasCuotas[fechasCuotas.length - 1].split('-').map(Number);
      if (y2 && m2) return Math.max((y2 - y1) * 12 + (m2 - m1), 1);
    }

    if (dc.plazo_meses != null) return Number(dc.plazo_meses);
    if (dc.plazo_anios != null) return Number(dc.plazo_anios) * 12;
    return null;
  });

  interesAnual = computed<number>(() => {
    const dc = this.venta()?.datos_credito;
    if (!dc) return 0;
    if (dc.tea_financiamiento != null) return Number(dc.tea_financiamiento);
    return (this.plazoMeses() ?? 0) > 24 ? 20.98 : 0;
  });

  /** TEM = (1+TEA)^(1/12) - 1, igual que F14 del Excel */
  tem = computed<number>(() => (Math.pow(1 + this.interesAnual() / 100, 1 / 12) - 1) * 100);

  cronogramaPagos = computed(() => this.cronograma().filter((c) => c.requiere_pago !== false));
  cronogramaMensual = computed(() =>
    this.venta()?.datos_credito?.frecuencia_cuota === 'anual' ? this.cronograma() : []
  );

  cuotasPagadas = computed(() => this.cronogramaPagos().filter((c) => c.estado === 'pagada').length);

  progresoCuotas = computed(() => {
    const total = this.cronogramaPagos().length;
    return total ? Math.round((this.cuotasPagadas() / total) * 100) : 0;
  });

  totalCronograma = computed(() => this.cronogramaPagos().reduce((acc, c) => acc + Number(c.monto_cuota), 0));

  totalCobrado = computed(() => this.cronogramaPagos().reduce((acc, c) => acc + Number(c.monto_pagado ?? 0), 0));

    /** Mismo cálculo que el drawer de contratos: total, pagado y saldo siempre coinciden */
  resumenSaldo = computed(() => {
    const r = (n: number) => Math.round(n * 100) / 100;
    const abonosCapital = this.amortizaciones().reduce((a, x) => a + x.monto, 0);
    const totalContrato = r(
      this.cronogramaPagos().reduce((a, c) => a + Number(c.monto_cuota ?? 0), 0) + abonosCapital
    );
    const pagado = r(
      this.pagos()
        .filter((p) => p.estado === 'validado' && p.tipo !== 'inicial' && p.tipo !== 'contado')
        .reduce((a, p) => a + Number(p.monto ?? 0), 0)
    );
    return { totalContrato, pagado, saldo: Math.max(r(totalContrato - pagado), 0) };
  });

  // ---------- Cronograma detallado (capital, amortización, intereses) ----------

  private num(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  /**
   * Todas las filas con las mismas columnas del cronograma simulado.
   * Usa lo que trae el servidor y completa lo que falte:
   * capital = vigente ANTES de amortizar; interés acumulado se reinicia en cada fecha de pago.
   */
  filasCronograma = computed<FilaCrono[]>(() => {
    const v = this.venta();
    const filas = this.cronograma() as any[];
    const financiado = Math.max(Number(v?.precio_total ?? 0) - Number(v?.datos_credito?.inicial_monto ?? 0), 0);
    const anual = v?.datos_credito?.frecuencia_cuota === 'anual';
    const abonos = [...this.amortizaciones()];
    let capital = financiado;
    let corrido = 0;

    return filas.map((c) => {
      const paga = c.requiere_pago !== false;
      const interesMensual = this.num(c.interes_mensual) ?? this.num(c.interes) ?? 0;
      corrido += interesMensual;

      // Tras un abono a capital, el capital vigente baja desde la primera fila posterior a su fecha efectiva
      const fechaFila = String(c.fecha_pago_programada ?? '').slice(0, 10);
      while (abonos.length && abonos[0].fe < fechaFila) {
        capital = Math.max(Math.round((capital - abonos.shift()!.aCapital) * 100) / 100, 0);
      }

      // Anual: interés acumulado del período (se reinicia en cada pago). Resto: interés de esa cuota.
      const acumulado = anual ? (this.num(c.interes_acumulado) ?? this.num(c.acumulado) ?? corrido) : interesMensual;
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
      capital = this.num(c.saldo_capital) ?? Math.max(capital - amortizacion, 0);
      return fila;
    });
  });

  /** Abonos a capital ya aplicados (amortizaciones validadas) */
  private amortizaciones = computed(() =>
    this.pagos()
      .filter((p) => p.tipo === 'amortizacion' && p.estado === 'validado' && !!p.detalle_amortizacion)
      .map((p) => ({
        fe: String(p.detalle_amortizacion.fecha_efectiva).slice(0, 10),
        aCapital: Number(p.detalle_amortizacion.a_capital ?? 0),
        monto: Number(p.monto ?? 0),
      }))
      .sort((a, b) => a.fe.localeCompare(b.fe))
  );

  /** Solo las filas donde el cliente paga */
  filasPago = computed<FilaCrono[]>(() => this.filasCronograma().filter((f) => f.paga));

  /** Totales como en el Excel: amortización = monto financiado, interés = cuotas - financiado */
  totalesCronograma = computed(() => {
    const r = (n: number) => Math.round(n * 100) / 100;
    const v = this.venta();
    const financiado = Math.max(Number(v?.precio_total ?? 0) - Number(v?.datos_credito?.inicial_monto ?? 0), 0);
    const abonado = this.amortizaciones().reduce((a, x) => a + x.monto, 0); // abonos a capital ya pagados
    const cuota = r(this.filasPago().reduce((a, f) => a + (f.cuotaOriginal ?? f.cuota), 0) + abonado);
    return { amortizacion: r(financiado), interes: r(Math.max(cuota - financiado, 0)), cuota };
  });

  /** "28 de dic del 2026" y, si trae hora, "28 de dic del 2026, 3:45 pm" */
  fmtFecha(f: string | null | undefined): string {
    if (!f) return '—';
    const s = String(f).trim();
    const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

    // Solo fecha (o fecha con 00:00:00 sin zona): se arma a mano para evitar el desfase de zona horaria
    const soloFecha = /^\d{4}-\d{2}-\d{2}([T ]00:00(:00(\.0+)?)?)?$/.test(s);
    let d: Date;
    if (soloFecha) {
      const [y, m, dd] = s.slice(0, 10).split('-').map(Number);
      d = new Date(y, m - 1, dd);
    } else {
      d = new Date(s.includes('T') ? s : s.replace(' ', 'T'));
    }
    if (isNaN(d.getTime())) return s;

    const fecha = `${d.getDate()} de ${meses[d.getMonth()]} del ${d.getFullYear()}`;
    if (soloFecha) return fecha;

    let h = d.getHours();
    const min = String(d.getMinutes()).padStart(2, '0');
    const ampm = h >= 12 ? 'pm' : 'am';
    h = h % 12 || 12;
    return `${fecha}, ${h}:${min} ${ampm}`;
  }
  
  // ---------- Ciclo de vida ----------
  ngOnInit(): void {
    this.idVenta = Number(this.route.snapshot.paramMap.get('id'));
    this.cargar();

    // Volvió de crear un cliente nuevo (ej. la empresa) para ponerlo como titular
    const idNuevo = Number(this.route.snapshot.queryParamMap.get('id_cliente'));
    if (idNuevo && sessionStorage.getItem('venta-cambio-titular') === String(this.idVenta)) {
      sessionStorage.removeItem('venta-cambio-titular');
      this.clienteService.obtener(idNuevo).subscribe((c) => {
        this.abrirTitular(c);
        this.router.navigate(['/dashboard/contratos/venta', this.idVenta], { replaceUrl: true });
      });
    }
    this.socket.conectar();
    this.suscripcionSocket = this.socket.onEvento.subscribe((evento) => {
      if (this.mostrarDesistir() && ['venta:actualizada', 'pago:actualizado', 'separacion:actualizada'].includes(evento.evento)) {
        this.cargarResumenDev();
      }
      if (evento.evento === 'venta:nueva' || evento.evento === 'venta:actualizada') {
        const data = evento.data as { id?: number };
        if (data?.id === this.idVenta) this.cargar();
      }
      if (evento.evento === 'pago:actualizado') {
        const d = evento.data as { id_contrato?: number };
        if (d?.id_contrato && d.id_contrato === this.venta()?.id_contrato) this.cargar();
      }
    });
  }

  ngOnDestroy(): void {
    this.suscripcionSocket?.unsubscribe();
    this.socket.desconectar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.ventaService.obtener(this.idVenta).subscribe({
      next: (res) => {
        this.venta.set(res);
        this.cargando.set(false);
        if (res.id_contrato) {
          this.contratoService.listarPagos(res.id_contrato).subscribe((p) => this.pagos.set(p));
          if (res.forma_pago === 'credito') {
            this.contratoService.cronograma(res.id_contrato).subscribe((c) => this.cronograma.set(c));
          } else {
            this.cronograma.set([]);
          }
        } else {
          this.cronograma.set([]);
          this.pagos.set([]);
        }
      },
      error: () => this.cargando.set(false),
    });
  }

  // ---------- Intercambio de lotes ----------

  /** Solo admin/gerencia, con contrato y sin documento firmado (igual que el backend) */
  puedeIntercambiar = computed(() => {
    const v = this.venta();
    return !!v && this.puedeDesistir() && !!v.id_contrato && !v.documento_firmado_url;
  });

  abrirIntercambio(): void {
    this.idVentaOtra = null;
    this.motivoIntercambio = '';
    this.candidatasIntercambio.set([]);
    this.mostrarIntercambio.set(true);

    const v = this.venta();
    if (!v) return;
    this.cargandoCandidatas.set(true);
    this.contratoService.listar(v.id_proyecto).subscribe({
      next: (lista) => {
        this.candidatasIntercambio.set(
          lista
            .filter(
              (c) =>
                !!c.id_venta &&
                c.id_venta !== v.id &&
                ['iniciada', 'documento_generado'].includes(c.fase_documental ?? '')
            )
            .sort((a, b) => (a.lote?.codigo ?? '').localeCompare(b.lote?.codigo ?? '', 'es', { numeric: true }))
        );
        this.cargandoCandidatas.set(false);
      },
      error: () => {
        this.cargandoCandidatas.set(false);
        this.toastService.error('No se pudo cargar la lista de ventas');
      },
    });
  }

  confirmarIntercambio(): void {
    const motivo = this.motivoIntercambio.trim();
    if (!this.idVentaOtra) {
      this.toastService.error('Indica el n.º de la otra venta');
      return;
    }
    if (motivo.length < 5) {
      this.toastService.error('Indica el motivo del intercambio (mínimo 5 caracteres)');
      return;
    }
    this.procesando.set(true);
    this.ventaService.intercambiarLotes(this.idVenta, Number(this.idVentaOtra), motivo).subscribe({
      next: () => {
        this.procesando.set(false);
        this.mostrarIntercambio.set(false);
        this.toastService.exito('Lotes intercambiados');
        this.cargar();
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo intercambiar los lotes');
      },
    });
  }

  // ---------- Navegación ----------

  volver(): void {
    // Si vienes de la lista de clientes, vuelves a ella con sus filtros
    const destino = this.route.snapshot.queryParamMap.get('volverA');
    if (destino && destino.startsWith('/dashboard/')) {
      this.router.navigateByUrl(destino);
      return;
    }
    this.router.navigate(['/dashboard/contratos']);
  }

  verSeparacion(): void {
    const id = this.venta()?.id_separacion;
    if (id) this.router.navigate(['/dashboard/separaciones', id]);
  }

  verCronogramaYPagos(): void {
    const id = this.venta()?.id_contrato;
    if (id) this.router.navigate(['/dashboard/contratos'], { queryParams: { abrir: id } });
  }

  // ---------- Documento ----------

  nombreDocumento(): string {
    const v = this.venta();
    if (!v) return 'Documento';
    return v.forma_pago === 'contado' ? 'Minuta' : 'Contrato Preparatorio';
  }

  generarDocumento(): void {
    this.procesando.set(true);
    this.ventaService.generarDocumento(this.idVenta, this.firmante()).subscribe({
      next: () => {
        this.procesando.set(false);
        this.toastService.exito(`${this.nombreDocumento()} generado correctamente`);
        this.cargar();
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo generar el documento');
      },
    });
  }

  /** Sube un Contrato Preparatorio / Minuta que ya existe, sin generarlo (ventas históricas) */
  onDocumentoManualSeleccionado(event: Event): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    if (!archivo) return;

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.subiendoManual.set(true);

    this.ventaService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.ventaService.subirDocumentoManual(this.idVenta, res.url).subscribe({
          next: () => {
            this.subiendoManual.set(false);
            this.toastService.exito(`${this.nombreDocumento()} registrado`);
            this.cargar();
          },
          error: (err) => {
            this.subiendoManual.set(false);
            this.toastService.error(err?.error?.detail ?? 'No se pudo registrar el documento');
          },
        });
      },
      error: (err) => {
        this.subiendoManual.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el archivo');
      },
    });
    input.value = '';
  }

  onDocumentoFirmadoSeleccionado(event: Event): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    if (!archivo) return;

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.subiendoFirmado.set(true);

    this.ventaService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.ventaService.subirDocumentoFirmado(this.idVenta, res.url).subscribe({
          next: () => {
            this.subiendoFirmado.set(false);
            this.toastService.exito('Documento firmado registrado');
            this.cargar();
          },
          error: (err) => {
            this.subiendoFirmado.set(false);
            this.toastService.error(err?.error?.detail ?? 'No se pudo guardar el documento firmado');
          },
        });
      },
      error: (err) => {
        this.subiendoFirmado.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el archivo');
      },
    });
    input.value = '';
  }

  registrarContrato(): void {
    this.procesando.set(true);
    this.ventaService.registrarContrato(this.idVenta).subscribe({
      next: () => {
        this.procesando.set(false);
        this.toastService.exito('Contrato registrado. El lote pasó a vendido.');
        this.cargar();
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo registrar el contrato');
      },
    });
  }



  abrirDesistir(): void {
    this.motivoDesistir = '';
    this.anulacionUrl.set('');
    this.resumenDev.set(null);
    this.mostrarDesistir.set(true);
    this.cargarResumenDev();
  }

  cargarResumenDev(): void {
    this.ventaService.resumenDevoluciones(this.idVenta).subscribe({
      next: (r) => {
        this.resumenDev.set(r);
        if (!this.motivoDesistir && r.motivo) this.motivoDesistir = r.motivo;
      },
      error: (err) => this.toastService.error(err?.error?.detail ?? 'No se pudo revisar las devoluciones'),
    });
  }

  solicitarDevoluciones(): void {
    const motivo = this.motivoDesistir.trim();
    if (!motivo) {
      this.toastService.error('Indica el motivo del desistimiento');
      return;
    }
    this.procesando.set(true);
    this.ventaService.solicitarDevoluciones(this.idVenta, motivo).subscribe({
      next: (r) => {
        this.procesando.set(false);
        this.resumenDev.set(r);
        this.toastService.exito('Devolución solicitada. Se avisó a Caja.');
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo solicitar la devolución');
      },
    });
  }

  cancelarDevoluciones(): void {
    if (!confirm('¿Cancelar la solicitud de devolución?')) return;
    this.procesando.set(true);
    this.ventaService.cancelarDevoluciones(this.idVenta).subscribe({
      next: (r) => {
        this.procesando.set(false);
        this.resumenDev.set(r);
        this.toastService.exito('Solicitud cancelada');
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo cancelar la solicitud');
      },
    });
  }

  onAnulacionSeleccionada(event: Event): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    input.value = '';
    if (!archivo) return;
    const formData = new FormData();
    formData.append('archivo', archivo);
    this.subiendoAnulacion.set(true);
    this.ventaService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.anulacionUrl.set(res.url);
        this.subiendoAnulacion.set(false);
      },
      error: (err) => {
        this.subiendoAnulacion.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el archivo');
      },
    });
  }

  etiquetaDevolucion(estado: string): string {
    const mapa: Record<string, string> = {
      pendiente: 'Por aprobar',
      pendiente_caja: 'En Caja',
      pendiente_facturacion: 'En Facturación',
      aprobada: 'Devuelto',
      completada: 'Devuelto',
    };
    return mapa[estado] ?? estado;
  }

  confirmarDesistir(): void {
    const motivo = this.motivoDesistir.trim();
    if (!motivo) {
      this.toastService.error('Indica el motivo del desistimiento');
      return;
    }
    this.procesando.set(true);
    this.ventaService.desistir(this.idVenta, motivo, this.anulacionUrl()).subscribe({
      next: () => {
        this.procesando.set(false);
        this.mostrarDesistir.set(false);
        this.toastService.exito('Venta desistida. El lote volvió a libre.');
        this.cargar();
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo registrar el desistimiento');
      },
    });
  }


    onDocumentoLegalSeleccionado(event: Event, tipo: 'escritura' | 'titulo'): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    if (!archivo) return;

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.subiendoLegal.set(tipo);

    this.ventaService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.ventaService.subirDocumentoLegal(this.idVenta, tipo, res.url).subscribe({
          next: () => {
            this.subiendoLegal.set(null);
            this.toastService.exito(tipo === 'escritura' ? 'Escritura pública registrada' : 'Título de propiedad registrado');
            this.cargar();
          },
          error: (err) => {
            this.subiendoLegal.set(null);
            this.toastService.error(err?.error?.detail ?? 'No se pudo guardar el documento');
          },
        });
      },
      error: (err) => {
        this.subiendoLegal.set(null);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el archivo');
      },
    });
    input.value = '';
  }

  // ---------- Compradores ----------

  abrirComprador(): void {
    this.clienteElegido = null;
    this.rolNuevoComprador = 'copropietario';
    this.motivoComprador = '';
    this.mostrarComprador.set(true);
  }


  sugerirConyuge(c: Cliente): void {
    this.abrirComprador();
    this.clienteElegido = c;
    this.rolNuevoComprador = 'conyuge';
  }


  documentosDe(v: Venta): string[] {
    return v.clientes.map((c) => c.numero_documento);
  }

  confirmarComprador(): void {
    if (!this.clienteElegido) {
      this.toastService.error('Selecciona un cliente');
      return;
    }
    const motivo = this.motivoComprador.trim();
    if (this.requiereAdenda() && motivo.length < 5) {
      this.toastService.error('Indica el motivo (mínimo 5 caracteres)');
      return;
    }
    this.procesando.set(true);
    this.ventaService.agregarComprador(this.idVenta, this.clienteElegido.id, this.rolNuevoComprador, motivo).subscribe({
      next: () => {
        this.procesando.set(false);
        this.mostrarComprador.set(false);
        this.toastService.exito('Comprador agregado');
        this.cargar();
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo agregar el comprador');
      },
    });
  }

  quitarComprador(idCliente: number): void {
    if (!confirm('¿Quitar a este comprador de la venta?')) return;
    this.procesando.set(true);
    this.ventaService.quitarComprador(this.idVenta, idCliente).subscribe({
      next: () => {
        this.procesando.set(false);
        this.toastService.exito('Comprador quitado');
        this.cargar();
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo quitar el comprador');
      },
    });
  }

  // ---------- Cambio de titular ----------

  abrirTitular(cliente?: Cliente): void {
    this.nuevoTitular = cliente ?? null;
    this.titularAnterior = 'quitar';
    this.motivoTitular = '';
    this.mostrarTitular.set(true);
  }

  /** Va a crear el cliente (ej. la empresa) y regresa a esta venta con el cliente listo como titular */
  crearClienteParaTitular(texto: string): void {
    sessionStorage.setItem('venta-cambio-titular', String(this.idVenta));
    const esNumero = /^\d{6,}$/.test(texto);
    this.router.navigate(['/dashboard/clientes/nuevo'], {
      queryParams: {
        ...(esNumero ? { documento: texto } : {}),
        returnTo: `/dashboard/contratos/venta/${this.idVenta}`,
      },
    });
  }

  confirmarTitular(): void {
    const v = this.venta();
    if (!v || !this.nuevoTitular) {
      this.toastService.error('Selecciona al nuevo titular');
      return;
    }
    const motivo = this.motivoTitular.trim();
    if (motivo.length < 5) {
      this.toastService.error('Indica el motivo del cambio (mínimo 5 caracteres)');
      return;
    }
    const total =
      v.clientes.length + (this.nuevoYaEsComprador ? 0 : 1) - (this.titularAnterior === 'quitar' ? 1 : 0);
    if (total > 4) {
      this.toastService.error('Una venta admite como máximo 4 compradores. Elige "Quitarlo de la venta".');
      return;
    }
    this.procesando.set(true);
    this.ventaService.cambiarTitular(this.idVenta, this.nuevoTitular.id, motivo, this.titularAnterior).subscribe({
      next: () => {
        this.procesando.set(false);
        this.mostrarTitular.set(false);
        this.toastService.exito('Titular cambiado. Quedó registrado en auditoría.');
        this.cargar();
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo cambiar el titular');
      },
    });
  }

  // ---------- Ubicación física ----------

  abrirUbicacion(): void {
    this.ubicarDocumento(this.venta()?.forma_pago === 'contado' ? 'minuta' : 'contrato_preparatorio');
  }

  /** Abre el formulario con el documento ya elegido y, si existe, con su última ubicación */
  ubicarDocumento(tipo: string): void {
    const actual = this.documentos().find((d) => d.tipo === tipo)?.actual;
    this.ubicacionForm = {
      tipo_documento: tipo,
      ubicacion: actual?.ubicacion ?? 'notaria',
      notaria_nombre: actual?.notaria_nombre,
      estado_tramite: actual?.estado_tramite ?? 'en_proceso',
      numero_tramite: actual?.numero_tramite,
      numero_titulo: actual?.numero_titulo,
    };
    this.mostrarUbicacion.set(true);
  }

  /** Cambio de estado en un clic: repite la última ubicación con el nuevo estado */
  cambiarTramite(tipo: string, estado: string): void {
    const actual = this.documentos().find((d) => d.tipo === tipo)?.actual;
    if (!actual) {
      this.ubicarDocumento(tipo);
      return;
    }
    if (actual.estado_tramite === estado) return;
    this.procesando.set(true);
    this.ventaService
      .registrarUbicacion(this.idVenta, {
        tipo_documento: tipo,
        ubicacion: actual.ubicacion,
        notaria_nombre: actual.notaria_nombre,
        numero_tramite: actual.numero_tramite,
        numero_titulo: actual.numero_titulo,
        estado_tramite: estado,
      })
      .subscribe({
        next: () => {
          this.procesando.set(false);
          this.toastService.exito(`${this.etiquetaTipoDocumento(tipo)}: ${this.etiquetaTramite(estado)}`);
          this.cargar();
        },
        error: (err) => {
          this.procesando.set(false);
          this.toastService.error(err?.error?.detail ?? 'No se pudo cambiar el estado');
        },
      });
  }

  guardarUbicacion(): void {
    if (!this.ubicacionForm.ubicacion) {
      this.toastService.error('Indica dónde está el documento');
      return;
    }
    this.procesando.set(true);
    this.ventaService.registrarUbicacion(this.idVenta, this.ubicacionForm).subscribe({
      next: () => {
        this.procesando.set(false);
        this.mostrarUbicacion.set(false);
        this.toastService.exito('Ubicación del documento registrada');
        this.cargar();
      },
      error: (err) => {
        this.procesando.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo registrar la ubicación');
      },
    });
  }

  // ---------- Etiquetas ----------

  etiquetaEstado(estado: string): string {
    const mapa: Record<string, string> = {
      iniciada: 'Iniciada',
      documento_generado: 'Documento generado',
      documento_firmado: 'Documento firmado',
      escriturada: 'Escriturada',
      finalizada: 'Finalizada',
      cancelada: 'Cancelada',
      anulada: 'Anulada',
    };
    return mapa[estado] ?? estado;
  }

  etiquetaUbicacion(u: string): string {
    const mapa: Record<string, string> = {
      notaria: 'Notaría',
      juez_de_paz: 'Juez de Paz',
      municipalidad: 'Municipalidad',
      archivo_central: 'Archivo Central',
      oficina_mazamari: 'Oficina Mazamari',
      oficina_huancayo: 'Oficina Huancayo',
      otro: 'Otro',
    };

    return mapa[u] ?? u;
  }

  etiquetaTipoDocumento(t: string): string {
    const mapa: Record<string, string> = {
      minuta: 'Minuta',
      contrato_preparatorio: 'Contrato Preparatorio',
      escritura: 'Escritura Pública',
      titulo: 'Título',
    };
    return mapa[t] ?? t;
  }

  etiquetaTramite(t: string): string {
    const mapa: Record<string, string> = {
      en_proceso: 'En proceso',
      pendiente: 'Pendiente',
      concretado: 'Concretado',
    };
    return mapa[t] ?? t;
  }

  etiquetaRol(rol: string): string {
    const mapa: Record<string, string> = { titular: 'Titular', conyuge: 'Cónyuge', copropietario: 'Copropietario' };
    return mapa[rol] ?? rol;
  }

  etiquetaFrecuencia(f: string | undefined): string {
    const mapa: Record<string, string> = {
      mensual: 'Mensual',
      bimestral: 'Bimestral',
      trimestral: 'Trimestral',
      anual: 'Anual',
      semestral: 'Semestral',
      unico: 'Pago único',
      personalizado: 'Personalizado',
    };
    return f ? (mapa[f] ?? f) : '—';
  }
}