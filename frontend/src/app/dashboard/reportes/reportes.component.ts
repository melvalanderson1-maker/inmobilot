import { CommonModule } from '@angular/common';
import { Component, HostListener, OnDestroy, OnInit, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { SocketService } from '../../core/services/socket.service';
import { AgruparReporte, DashboardReportes, Proyecto, PuntoSerie } from '../../core/models';

type Modo = 'cantidad' | 'monto';
type MetricaEj = 'clientes' | 'separaciones' | 'ventas' | 'monto_vendido';
type Atajo = 'hoy' | '7d' | '30d' | 'mes' | 'anio' | 'anio_ant' | '12m';

type ClaveGrafico = 'sep' | 'ven' | 'con' | 'cob' | 'proy';

interface Barra {
  pct: number;
  etiqueta: string;
  mostrar: boolean;
  mostrarAmp: boolean;
  valor: string;
  tip: string;
  pos: 'l' | 'c' | 'r';
  vacio: boolean;
}

interface Grafico {
  linea: string;
  area: string;
  barras: Barra[];
  maxTxt: string;
  mitadTxt: string;
  total: number;
  totalMonto: number;
  vacio: boolean;
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const ESTADOS_LOTE = [
  { clave: 'libre', etiqueta: 'Libres' },
  { clave: 'separado', etiqueta: 'Separados' },
  { clave: 'vendido', etiqueta: 'Vendidos' },
  { clave: 'bloqueado', etiqueta: 'Bloqueados' },
] as const;

const ETIQ_SEP: Record<string, string> = {
  pendiente_caja: 'Pendiente en caja',
  pendiente_facturacion: 'Pendiente de facturar',
  vigente: 'Vigente',
  vencida: 'Vencida',
  convertida: 'Convertida en venta',
  devolucion_pendiente: 'Devolución pendiente',
  devuelta: 'Devuelta',
  rechazada: 'Rechazada',
  anulada: 'Anulada',
};

const TONO_SEP: Record<string, string> = {
  vigente: 'ok',
  convertida: 'ok',
  pendiente_caja: 'warn',
  pendiente_facturacion: 'warn',
  devolucion_pendiente: 'warn',
  vencida: 'bad',
  rechazada: 'bad',
  anulada: 'bad',
  devuelta: 'mute',
};

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function partes(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}

@Component({
  selector: 'app-reportes',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './reportes.component.html',
  styleUrl: './reportes.component.css',
})
export class ReportesComponent implements OnInit, OnDestroy {
  proyectos = signal<Proyecto[]>([]);
  idProyecto: number | null = null;

  desde = signal('');
  hasta = signal('');
  agrupar = signal<AgruparReporte>('mes');
  idEjecutivo = signal<number | null>(null);
  atajo = signal<Atajo | null>('12m');
  modo = signal<Modo>('cantidad');
  metrica = signal<MetricaEj>('clientes');

  data = signal<DashboardReportes | null>(null);
  listaEjecutivos = signal<{ id: number; nombre: string }[]>([]);
  cargando = signal(false);
  refrescando = signal(false);
  error = signal('');
  aviso = signal('');

  atajos: { valor: Atajo; etiqueta: string }[] = [
    { valor: 'hoy', etiqueta: 'Hoy' },
    { valor: '7d', etiqueta: '7 días' },
    { valor: '30d', etiqueta: '30 días' },
    { valor: 'mes', etiqueta: 'Este mes' },
    { valor: '12m', etiqueta: '12 meses' },
    { valor: 'anio', etiqueta: 'Este año' },
    { valor: 'anio_ant', etiqueta: 'Año pasado' },
  ];

  agrupaciones: { valor: AgruparReporte; etiqueta: string }[] = [
    { valor: 'dia', etiqueta: 'Día' },
    { valor: 'semana', etiqueta: 'Semana' },
    { valor: 'mes', etiqueta: 'Mes' },
    { valor: 'anio', etiqueta: 'Año' },
  ];

  metricas: { valor: MetricaEj; etiqueta: string }[] = [
    { valor: 'clientes', etiqueta: 'Clientes' },
    { valor: 'separaciones', etiqueta: 'Separaciones' },
    { valor: 'ventas', etiqueta: 'Ventas' },
    { valor: 'monto_vendido', etiqueta: 'Monto' },
  ];

  esEjecutivo = computed(() => this.auth.usuario()?.rol?.clave === 'ejecutivo_ventas');

  // ---------- Inventario ----------
  segmentos = computed(() => {
    const d = this.data();
    if (!d) return [];
    const t = d.lotes.total || 1;
    let acum = 0;
    return ESTADOS_LOTE.map((e) => {
      const x = d.lotes[e.clave];
      const pct = (x.cantidad / t) * 100;
      const seg = {
        clave: e.clave as string,
        etiqueta: e.etiqueta as string,
        cantidad: x.cantidad,
        valor: x.valor,
        pct,
        dash: `${pct > 1 ? pct - 0.8 : pct} ${100 - (pct > 1 ? pct - 0.8 : pct)}`,
        offset: -acum,
      };
      acum += pct;
      return seg;
    });
  });

  pctVendido = computed(() => {
    const d = this.data();
    return d && d.lotes.total > 0 ? (d.lotes.vendido.cantidad / d.lotes.total) * 100 : 0;
  });

  valorInventario = computed(() => {
    const d = this.data();
    return d ? d.lotes.libre.valor + d.lotes.separado.valor + d.lotes.vendido.valor + d.lotes.bloqueado.valor : 0;
  });

  // ---------- Dinero ----------
  pctRecaudado = computed(() => {
    const d = this.data()?.dinero;
    if (!d) return 0;
    const base = d.cobrado_total + d.por_cobrar;
    return base > 0 ? (d.cobrado_total / base) * 100 : 0;
  });

  pctPagos = computed(() => {
    const d = this.data()?.dinero;
    if (!d || d.cobrado_total <= 0) return 0;
    return Math.max(0, Math.min(100, (d.cobrado_pagos / d.cobrado_total) * 100));
  });

  // ---------- Navegación del periodo (paginación) ----------
  pagina = signal(0); // 0 = tramo más reciente

  private readonly TAM: Record<AgruparReporte, number> = { dia: 31, semana: 26, mes: 12, anio: 20 };

  tamPagina = computed(() => this.TAM[this.agrupar()]);

  private largoSerie = computed(() => {
    const s = this.data()?.series;
    if (!s) return 0;
    return Math.max(s.separaciones.length, s.ventas.length, s.contratos.length, s.cobrado.length);
  });

  totalPaginas = computed(() => Math.max(1, Math.ceil(this.largoSerie() / this.tamPagina())));
  hayAnterior = computed(() => this.pagina() < this.totalPaginas() - 1);
  haySiguiente = computed(() => this.pagina() > 0);

  /** Recorta la serie al tramo que se está viendo */
  private recorte(serie: PuntoSerie[]): PuntoSerie[] {
    const tam = this.tamPagina();
    if (serie.length <= tam) return serie;
    const p = Math.min(this.pagina(), this.totalPaginas() - 1);
    const fin = Math.max(tam, serie.length - p * tam);
    return serie.slice(fin - tam, fin);
  }

  /** Texto "desde – hasta" del tramo visible */
  ventana = computed(() => {
    const s = this.recorte(this.data()?.series.separaciones ?? []);
    if (!s.length) return { desde: '', hasta: '' };
    const agr = this.agrupar();
    return {
      desde: this.etiqueta(s[0].periodo, agr, true),
      hasta: this.etiqueta(s[s.length - 1].periodo, agr, true),
    };
  });

  anterior(): void { if (this.hayAnterior()) this.pagina.update((p) => p + 1); }
  siguiente(): void { if (this.haySiguiente()) this.pagina.update((p) => p - 1); }
  irActual(): void { this.pagina.set(0); }

  // ---------- Gráficos ----------
  chSep = computed(() => this.graf(this.data()?.series.separaciones ?? [], this.modo(), this.agrupar()));
  chVen = computed(() => this.graf(this.data()?.series.ventas ?? [], this.modo(), this.agrupar()));
  chCon = computed(() => this.graf(this.data()?.series.contratos ?? [], this.modo(), this.agrupar()));
  chCob = computed(() => this.graf(this.data()?.series.cobrado ?? [], 'monto', this.agrupar()));
  chProy = computed(() => this.armar(this.data()?.proyeccion_cobros ?? [], 'monto', 'mes'));

  private graf(serie: PuntoSerie[], modo: Modo, agr: AgruparReporte): Grafico {
    return this.armar(this.recorte(serie), modo, agr, serie);
  }

    // ---------- Vista ampliada ----------
  ampliado = signal<ClaveGrafico | null>(null);

  vistaAmpliada = computed(() => {
    switch (this.ampliado()) {
      case 'sep': return { ch: this.chSep(), titulo: 'Separaciones', tono: 'amber', principal: this.modo() };
      case 'ven': return { ch: this.chVen(), titulo: 'Ventas', tono: 'brand', principal: this.modo() };
      case 'con': return { ch: this.chCon(), titulo: 'Contratos', tono: 'info', principal: this.modo() };
      case 'cob': return { ch: this.chCob(), titulo: 'Cobrado en el periodo', tono: 'brand', principal: 'monto' as Modo };
      case 'proy': return { ch: this.chProy(), titulo: 'Por cobrar · próximos 12 meses', tono: 'info', principal: 'monto' as Modo };
      default: return null;
    }
  });

  resumenPeriodo = computed(() => {
    const f = (s: string) => {
      const { y, m, d } = partes(s);
      return `${d} ${MESES[m - 1]} ${y}`;
    };
    const g = this.agrupaciones.find((x) => x.valor === this.agrupar())?.etiqueta ?? '';
    return { desde: f(this.desde()), hasta: f(this.hasta()), agrupar: g.toLowerCase() };
  });

  ampliar(k: ClaveGrafico): void {
    this.ampliado.set(k);
    document.body.style.overflow = 'hidden';
  }

  @HostListener('document:keydown.escape')
  cerrar(): void {
    if (!this.ampliado()) return;
    this.ampliado.set(null);
    document.body.style.overflow = '';
  }

  estados = computed(() => {
    const d = this.data();
    if (!d) return [];
    const filas = Object.entries(d.separaciones_por_estado)
      .map(([k, n]) => ({ clave: k, etiqueta: ETIQ_SEP[k] ?? k, n, tono: TONO_SEP[k] ?? 'mute' }))
      .sort((a, b) => b.n - a.n);
    const max = Math.max(...filas.map((f) => f.n), 1);
    return filas.map((f) => ({ ...f, pct: (f.n / max) * 100 }));
  });

  totalSeparaciones = computed(() => this.estados().reduce((s, f) => s + f.n, 0));

  ranking = computed(() => {
    const d = this.data();
    if (!d) return [];
    const m = this.metrica();
    const filas = [...d.ejecutivos].sort((a, b) => b[m] - a[m]);
    const max = Math.max(...filas.map((f) => f[m]), 1);
    return filas.map((f) => ({ ...f, pct: (f[m] / max) * 100 }));
  });

  private req?: Subscription;
  private subSocket?: Subscription;
  private timerSocket: any;

  constructor(private api: ApiService, private auth: AuthService, private socket: SocketService) {}

  ngOnInit(): void {
    this.fijarAtajo('12m');

    this.api.get<Proyecto[]>('/proyectos').subscribe((proyectos) => {
      this.proyectos.set(proyectos);
      if (proyectos.length > 0) {
        this.idProyecto = proyectos[0].id;
        this.cargar();
      }
    });

    this.socket.conectar();
    this.subSocket = this.socket.onEvento.subscribe((e) => {
      if (['contrato:nuevo', 'contrato:pago_registrado', 'venta:actualizada'].includes(e.evento)) {
        clearTimeout(this.timerSocket);
        this.timerSocket = setTimeout(() => this.cargar(true), 400);
      }
    });
  }

  ngOnDestroy(): void {
    document.body.style.overflow = '';
    clearTimeout(this.timerSocket);
    this.req?.unsubscribe();
    this.subSocket?.unsubscribe();
    this.socket.desconectar();
  }

  // ---------- Filtros ----------
  private fijarAtajo(a: Atajo): void {
    const hoy = new Date();
    const y = hoy.getFullYear();
    const m = hoy.getMonth();
    let desde = hoy;
    let hasta = hoy;
    let agr: AgruparReporte = 'dia';

    switch (a) {
      case '7d': desde = new Date(y, m, hoy.getDate() - 6); break;
      case '30d': desde = new Date(y, m, hoy.getDate() - 29); break;
      case 'mes': desde = new Date(y, m, 1); break;
      case '12m': desde = new Date(y, m - 11, 1); agr = 'mes'; break;
      case 'anio': desde = new Date(y, 0, 1); agr = 'mes'; break;
      case 'anio_ant':
        desde = new Date(y - 1, 0, 1);
        hasta = new Date(y - 1, 11, 31);
        agr = 'mes';
        break;
    }

    this.desde.set(iso(desde));
    this.hasta.set(iso(hasta));
    this.agrupar.set(agr);
    this.atajo.set(a);
  }

  elegirAtajo(a: Atajo): void {
    this.fijarAtajo(a);
    this.cargar();
  }

  cambiarDesde(v: string): void {
    if (!v) return;
    this.desde.set(v);
    this.atajo.set(null);
    this.cargar();
  }

  cambiarHasta(v: string): void {
    if (!v) return;
    this.hasta.set(v);
    this.atajo.set(null);
    this.cargar();
  }

  cambiarAgrupar(a: AgruparReporte): void {
    this.agrupar.set(a);
    this.cargar();
  }

  cambiarEjecutivo(id: number | null): void {
    this.idEjecutivo.set(id);
    this.cargar();
  }

  cambiarProyecto(): void {
    this.idEjecutivo.set(null);
    this.listaEjecutivos.set([]);
    this.data.set(null);
    this.cargar();
  }

  limpiarEjecutivo(): void {
    this.cambiarEjecutivo(null);
  }

  // ---------- Carga ----------
  cargar(silencioso = false): void {
    if (!this.idProyecto) return;

    if (this.desde() > this.hasta()) {
      this.error.set('La fecha inicial no puede ser mayor a la final');
      return;
    }
    this.error.set('');
    this.aviso.set('');
    if (!silencioso) this.pagina.set(0);

    const dias = Math.round((Date.parse(this.hasta()) - Date.parse(this.desde())) / 864e5);
    if (this.agrupar() === 'dia' && dias > 370) {
      this.agrupar.set('semana');
      this.aviso.set('Por día el máximo es un año: se agrupó por semana.');
    }

    if (!silencioso) {
      if (this.data()) this.refrescando.set(true);
      else this.cargando.set(true);
    }

    const params: Record<string, string | number | null> = {
      id_proyecto: this.idProyecto,
      desde: this.desde(),
      hasta: this.hasta(),
      agrupar: this.agrupar(),
      id_ejecutivo: this.idEjecutivo(),
    };

    this.req?.unsubscribe();
    this.req = this.api.get<DashboardReportes>('/reportes/dashboard', params).subscribe({
      next: (r) => {
        this.data.set(r);
        if (!r.filtros.id_ejecutivo && !this.esEjecutivo()) {
          this.listaEjecutivos.set(r.ejecutivos.map((e) => ({ id: e.id, nombre: e.nombre })));
        }
        this.cargando.set(false);
        this.refrescando.set(false);
      },
      error: (e) => {
        this.error.set(e?.error?.detail || 'No se pudo cargar el reporte');
        this.cargando.set(false);
        this.refrescando.set(false);
      },
    });
  }

  // ---------- Formato ----------
  mon(n: number): string {
    const a = Math.abs(n);
    const quitar = (s: string) => s.replace(/\.?0+$/, '');
    if (a >= 1e6) return quitar((n / 1e6).toFixed(2)) + ' M';
    if (a >= 1e3) return quitar((n / 1e3).toFixed(1)) + ' K';
    return Math.round(n).toLocaleString('es-PE');
  }

  completo(n: number): string {
    return n.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  valorMetrica(f: { clientes: number; separaciones: number; ventas: number; monto_vendido: number }): string {
    return this.metrica() === 'monto_vendido' ? 'S/ ' + this.mon(f.monto_vendido) : String(f[this.metrica()]);
  }

  private etiqueta(p: string, agr: AgruparReporte, larga: boolean): string {
    const { y, m, d } = partes(p);
    switch (agr) {
      case 'anio': return String(y);
      case 'mes': return larga ? `${MESES[m - 1]} ${y}` : `${MESES[m - 1]} ${String(y).slice(2)}`;
      case 'semana': return larga ? `Semana del ${d} ${MESES[m - 1]} ${y}` : `${d} ${MESES[m - 1]}`;
      default: return larga ? `${d} ${MESES[m - 1]} ${y}` : `${d} ${MESES[m - 1]}`;
    }
  }

  private armar(serie: PuntoSerie[], modo: Modo, agr: AgruparReporte, completa: PuntoSerie[] = serie): Grafico {
    const esMonto = modo === 'monto';
    const vals = serie.map((p) => (esMonto ? p.monto : p.cantidad));
    const max = Math.max(...vals, 0);
    const n = serie.length;
    const paso = Math.max(1, Math.ceil(n / 8));
    const pasoAmp = Math.max(1, Math.ceil(n / 14));
    const fmt = (v: number) => (esMonto ? this.mon(v) : String(Math.round(v)));

    // Curva suave en un lienzo de 100 x 100
    const pts = vals.map((v, i) => ({
      x: ((i + 0.5) / n) * 100,
      y: max > 0 ? 100 - (v / max) * 100 : 100,
    }));
    const linea = pts
      .map((p, i) => {
        if (i === 0) return `M${p.x},${p.y}${n === 1 ? ' h0' : ''}`;
        const a = pts[i - 1];
        const cx = (a.x + p.x) / 2;
        return `C${cx},${a.y} ${cx},${p.y} ${p.x},${p.y}`;
      })
      .join(' ');
    const area = n ? `${linea} L${pts[n - 1].x},100 L${pts[0].x},100 Z` : '';

    return {
      linea,
      area,
      barras: serie.map((p, i) => ({
        pct: max > 0 ? (vals[i] / max) * 100 : 0,
        etiqueta: this.etiqueta(p.periodo, agr, false),
        mostrar: i % paso === 0,
        mostrarAmp: i % pasoAmp === 0,
        valor: fmt(vals[i]),
        tip: `${this.etiqueta(p.periodo, agr, true)}: ${p.cantidad} · S/ ${this.mon(p.monto)}`,
        pos: (i < n * 0.2 ? 'l' : i > n * 0.8 ? 'r' : 'c') as 'l' | 'c' | 'r',
        vacio: vals[i] === 0,
      })),
      maxTxt: fmt(max),
      mitadTxt: fmt(max / 2),
      total: completa.reduce((s, p) => s + p.cantidad, 0),
      totalMonto: completa.reduce((s, p) => s + p.monto, 0),
      vacio: n === 0 || max === 0,
    };
  }
}