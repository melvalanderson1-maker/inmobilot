import { CommonModule } from '@angular/common';
import { Component, HostListener, OnDestroy, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { Cliente } from '../../core/models';
import { Pagina, PaginadorComponent } from '../../shared/paginador/paginador.component';

interface ResumenClientes {
  total: number;
  por_ejecutivo: { id: number; nombre: string; total: number }[];
  situaciones: Record<string, number>;
  tipos: Record<string, number>;
  lotes_cancelados?: number;
}

interface OperacionCliente {
  tipo: 'venta' | 'separacion';
  id: number;
  codigo: string;
  lote: string;
  estado: string;
  fecha: string | null;
  id_contrato?: number | null;
  cancelado?: boolean;
  fecha_cancelacion?: string | null;
  nula: boolean;
  puede_abrir: boolean;
}

interface GrupoOps {
  titulo: string;
  items: OperacionCliente[];
  muted?: boolean;
}

interface ClienteFila extends Cliente {
  n_ventas?: number;
  n_separaciones?: number;
  n_cancelados?: number;
  ultima_cancelacion?: string | null;
  ventas?: OperacionCliente[];
  separaciones?: OperacionCliente[];
  principales: OperacionCliente[];
  grupos: GrupoOps[];
}

interface MenuOps {
  c: ClienteFila;
  top: number | null;
  bottom: number | null;
  left: number;
  ancho: number;
}

@Component({
  selector: 'app-clientes-list',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PaginadorComponent],
  templateUrl: './clientes-list.component.html',
  styleUrl: './clientes-list.component.css',
})
export class ClientesListComponent implements OnInit, OnDestroy {
  clientes = signal<ClienteFila[]>([]);
  total = signal(0);
  pagina = signal(1);
  porPagina = signal(20);
  cargando = signal(false);
  refrescando = signal(false);
  resumen = signal<ResumenClientes | null>(null);
  menu = signal<MenuOps | null>(null);

  busqueda = '';
  filtroTipo: 'todos' | 'natural' | 'juridica' = 'todos';
  /** '' = todos los ejecutivos, o el id del ejecutivo elegido */
  filtroEjecutivo = '';
  /** '' = todas las situaciones */
  filtroSituacion = '';
  filtroActivo: '' | 'true' | 'false' = '';
  fechaDesde = '';
  fechaHasta = '';
  cancelDesde = '';
  cancelHasta = '';
  orden: 'recientes' | 'antiguos' | 'nombre' | 'cancelacion' = 'recientes';

  readonly situaciones = [
    { v: '', t: 'Todos' },
    { v: 'cancelado', t: 'Cancelaron' },
    { v: 'con_deuda', t: 'Con deuda' },
    { v: 'pagando', t: 'Pagando' },
    { v: 'separacion_vigente', t: 'Separación vigente' },
    { v: 'con_compra', t: 'Con compra' },
    { v: 'sin_operaciones', t: 'Sin operaciones' },
  ];
  private readonly etiquetas: Record<string, string> = {
    cancelado: 'Canceló',
    con_deuda: 'Con deuda',
    pagando: 'Pagando',
    separacion_vigente: 'Separación vigente',
    con_compra: 'Con compra',
    sin_operaciones: 'Sin operaciones',
  };
  private readonly estadosOp: Record<string, string> = {
    iniciada: 'Iniciada',
    documento_generado: 'Doc. generado',
    documento_firmado: 'Firmada',
    escriturada: 'Escriturada',
    finalizada: 'Finalizada',
    cancelada: 'Cancelada',
    anulada: 'Anulada',
    vigente: 'Vigente',
    pendiente_caja: 'Pend. caja',
    pendiente_facturacion: 'Pend. facturación',
    vencida: 'Vencida',
    convertida: 'Convertida',
    devolucion_pendiente: 'Devolución pend.',
    devuelta: 'Devuelta',
    rechazada: 'Rechazada',
  };

  private req?: Subscription;
  private reqResumen?: Subscription;
  private timer: any;
  private onScrollDoc = (e: Event) => {
    const t = e.target as HTMLElement | null;
    if (!t || !(t as any).closest || !t.closest('.acc-pop')) this.menu.set(null);
  };

  constructor(
    private router: Router,
    private route: ActivatedRoute,
    private api: ApiService,
    public auth: AuthService,
  ) {}

  get esEjecutivo(): boolean {
    return this.auth.usuario()?.rol?.clave === 'ejecutivo_ventas';
  }

  get hayFiltros(): boolean {
    return !!(
      this.busqueda.trim() || this.filtroTipo !== 'todos' || this.filtroSituacion || this.filtroActivo ||
      this.fechaDesde || this.fechaHasta || this.cancelDesde || this.cancelHasta ||
      this.filtroEjecutivo !== this.ejecutivoPorDefecto
    );
  }

  /** El ejecutivo de ventas entra viendo sus clientes; los demás roles, todos. */
  private get ejecutivoPorDefecto(): string {
    const id = this.auth.usuario()?.id;
    return this.esEjecutivo && id ? String(id) : '';
  }

  ngOnInit(): void {
    document.addEventListener('scroll', this.onScrollDoc, true);
    this.leerUrl();
    this.pedir();
    this.pedirResumen();
  }

  ngOnDestroy(): void {
    document.removeEventListener('scroll', this.onScrollDoc, true);
    clearTimeout(this.timer);
    this.req?.unsubscribe();
    this.reqResumen?.unsubscribe();
  }

  @HostListener('document:click')
  @HostListener('document:keydown.escape')
  @HostListener('window:resize')
  cerrarMenu(): void {
    if (this.menu()) this.menu.set(null);
  }

  // ---------------------------------------------------------------- URL --
  /** Los filtros viven en la dirección: al volver con "Atrás" se restauran solos. */
  private leerUrl(): void {
    const p = this.route.snapshot.queryParamMap;
    this.busqueda = p.get('q') ?? '';
    this.filtroTipo = (p.get('tipo') as any) || 'todos';
    const ej = p.get('ej');
    this.filtroEjecutivo = ej === null ? this.ejecutivoPorDefecto : ej === 'todos' ? '' : ej;
    this.filtroSituacion = p.get('sit') ?? '';
    this.filtroActivo = (p.get('act') as any) || '';
    this.fechaDesde = p.get('desde') ?? '';
    this.fechaHasta = p.get('hasta') ?? '';
    this.cancelDesde = p.get('cdesde') ?? '';
    this.cancelHasta = p.get('chasta') ?? '';
    this.orden = (p.get('orden') as any) || 'recientes';
    this.pagina.set(Number(p.get('pag')) || 1);
    this.porPagina.set(Number(p.get('pp')) || 20);
  }

  private escribirUrl(): void {
    this.router.navigate([], {
      relativeTo: this.route,
      replaceUrl: true,
      queryParams: {
        q: this.busqueda.trim() || null,
        tipo: this.filtroTipo !== 'todos' ? this.filtroTipo : null,
        ej: this.filtroEjecutivo || 'todos',
        sit: this.filtroSituacion || null,
        act: this.filtroActivo || null,
        desde: this.fechaDesde || null,
        hasta: this.fechaHasta || null,
        cdesde: this.cancelDesde || null,
        chasta: this.cancelHasta || null,
        orden: this.orden !== 'recientes' ? this.orden : null,
        pag: this.pagina() > 1 ? this.pagina() : null,
        pp: this.porPagina() !== 20 ? this.porPagina() : null,
      },
    });
  }

  /** Parámetro para que la venta/separación sepa a dónde volver (esta misma lista, con sus filtros). */
  paramsVolver(): Record<string, string> {
    return { volverA: this.router.url };
  }

  // ------------------------------------------------------------ filtros --
  /** Cambió un filtro: vuelve a la página 1 y refresca lista + contadores */
  cargar(): void {
    clearTimeout(this.timer);
    this.pagina.set(1);
    this.escribirUrl();
    this.pedir();
    this.pedirResumen();
  }

  /** Búsqueda mientras se escribe, con espera de 300 ms */
  alEscribir(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.cargar(), 300);
  }

  elegirEjecutivo(id: string): void {
    this.filtroEjecutivo = id;
    this.cargar();
  }

  elegirSituacion(v: string): void {
    this.filtroSituacion = v;
    if (v === 'cancelado' && this.orden === 'recientes') this.orden = 'cancelacion';
    if (v !== 'cancelado') {
      this.cancelDesde = '';
      this.cancelHasta = '';
      if (this.orden === 'cancelacion') this.orden = 'recientes';
    }
    this.cargar();
  }

  elegirTipo(v: 'todos' | 'natural' | 'juridica'): void {
    this.filtroTipo = v;
    this.cargar();
  }

  private iso(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /** Atajos para el rango de fechas de cancelación */
  rangoCancelacion(tipo: 'ultimos30' | 'mes' | 'mes_pasado' | 'anio' | 'todo'): void {
    const hoy = new Date();
    if (tipo === 'todo') {
      this.cancelDesde = '';
      this.cancelHasta = '';
    } else if (tipo === 'ultimos30') {
      const d = new Date(hoy);
      d.setDate(d.getDate() - 30);
      this.cancelDesde = this.iso(d);
      this.cancelHasta = this.iso(hoy);
    } else if (tipo === 'mes') {
      this.cancelDesde = this.iso(new Date(hoy.getFullYear(), hoy.getMonth(), 1));
      this.cancelHasta = this.iso(new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0));
    } else if (tipo === 'mes_pasado') {
      this.cancelDesde = this.iso(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1));
      this.cancelHasta = this.iso(new Date(hoy.getFullYear(), hoy.getMonth(), 0));
    } else {
      this.cancelDesde = this.iso(new Date(hoy.getFullYear(), 0, 1));
      this.cancelHasta = this.iso(new Date(hoy.getFullYear(), 11, 31));
    }
    this.cargar();
  }

  limpiarFiltros(): void {
    this.busqueda = '';
    this.filtroTipo = 'todos';
    this.filtroSituacion = '';
    this.filtroActivo = '';
    this.fechaDesde = '';
    this.fechaHasta = '';
    this.cancelDesde = '';
    this.cancelHasta = '';
    this.orden = 'recientes';
    this.filtroEjecutivo = this.ejecutivoPorDefecto;
    this.cargar();
  }

  irAPagina(n: number): void {
    this.pagina.set(n);
    this.escribirUrl();
    this.pedir();
  }

  cambiarTamano(n: number): void {
    this.porPagina.set(n);
    this.cargar();
  }

  private filtros(): Record<string, string | number> {
    const p: Record<string, string | number> = {};
    if (this.busqueda.trim()) p['busqueda'] = this.busqueda.trim();
    if (this.filtroTipo !== 'todos') p['tipo_persona'] = this.filtroTipo;
    if (this.filtroEjecutivo) p['id_usuario'] = Number(this.filtroEjecutivo);
    if (this.filtroSituacion) p['situacion'] = this.filtroSituacion;
    if (this.filtroActivo) p['activo'] = this.filtroActivo;
    if (this.fechaDesde) p['fecha_desde'] = this.fechaDesde;
    if (this.fechaHasta) p['fecha_hasta'] = this.fechaHasta;
    if (this.filtroSituacion === 'cancelado') {
      if (this.cancelDesde) p['cancel_desde'] = this.cancelDesde;
      if (this.cancelHasta) p['cancel_hasta'] = this.cancelHasta;
    }
    return p;
  }

  private pedir(): void {
    if (this.clientes().length === 0) this.cargando.set(true);
    else this.refrescando.set(true);

    const params = { ...this.filtros(), orden: this.orden, pagina: this.pagina(), por_pagina: this.porPagina() };

    this.req?.unsubscribe();
    this.req = this.api.get<Pagina<ClienteFila>>('/clientes/paginado', params).subscribe({
      next: (r) => {
        this.clientes.set(r.items.map((c) => this.enriquecer(c)));
        this.total.set(r.total);
        if (r.pagina !== this.pagina()) {
          this.pagina.set(r.pagina);
          this.escribirUrl();
        }
        this.cargando.set(false);
        this.refrescando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.refrescando.set(false);
      },
    });
  }

  private pedirResumen(): void {
    this.reqResumen?.unsubscribe();
    this.reqResumen = this.api.get<ResumenClientes>('/clientes/resumen', this.filtros()).subscribe({
      next: (r) => this.resumen.set(r),
      error: () => {},
    });
  }

  // --------------------------------------------------------- operaciones --
  /** Ordena las operaciones del cliente: lo vigente primero y el historial aparte. */
  private enriquecer(c: ClienteFila): ClienteFila {
    const ventas = c.ventas ?? [];
    const seps = c.separaciones ?? [];
    const ventasOk = ventas.filter((v) => !v.nula);
    const sepsActivas = seps.filter((s) => !s.nula && s.estado !== 'convertida');
    const historial = [
      ...seps.filter((s) => s.nula || s.estado === 'convertida'),
      ...ventas.filter((v) => v.nula),
    ];
    const grupos: GrupoOps[] = [];
    if (ventasOk.length) grupos.push({ titulo: 'Ventas y contratos', items: ventasOk });
    if (sepsActivas.length) grupos.push({ titulo: 'Separaciones', items: sepsActivas });
    if (historial.length) grupos.push({ titulo: 'Historial (convertidas y anuladas)', items: historial, muted: true });
    return { ...c, principales: [...ventasOk, ...sepsActivas], grupos };
  }

  puedeAbrir(op: OperacionCliente): boolean {
    return op.puede_abrir && this.auth.tieneModulo(op.tipo === 'venta' ? 'contratos' : 'separaciones');
  }

  rutaOp(op: OperacionCliente): any[] {
    return op.tipo === 'venta' ? ['/dashboard/contratos/venta', op.id] : ['/dashboard/separaciones', op.id];
  }

  textoAccion(op: OperacionCliente): string {
    return op.tipo === 'venta' ? 'Ver venta' : 'Ver separación';
  }

  abrirMenu(c: ClienteFila, ev: Event): void {
    ev.stopPropagation();
    if (this.menu()?.c.id === c.id) {
      this.menu.set(null);
      return;
    }
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const ancho = Math.min(400, window.innerWidth - 16);
    const left = Math.min(Math.max(8, r.right - ancho), window.innerWidth - ancho - 8);
    const abajo = window.innerHeight - r.bottom;
    this.menu.set(
      abajo > 320 || abajo > r.top
        ? { c, top: r.bottom + 6, bottom: null, left, ancho }
        : { c, top: null, bottom: window.innerHeight - r.top + 6, left, ancho },
    );
  }

  estadoOp(e: string): string {
    return this.estadosOp[e] ?? e;
  }

  fmtFecha(iso?: string | null): string {
    if (!iso) return '—';
    const [y, m, d] = iso.slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }

  tituloCancelaciones(c: ClienteFila): string {
    return (c.ventas ?? [])
      .filter((v) => v.cancelado)
      .map((v) => `Lote ${v.lote}: ${this.fmtFecha(v.fecha_cancelacion)}`)
      .join(' · ');
  }

  contarSituacion(v: string): number | string {
    return this.resumen()?.situaciones?.[v || 'todos'] ?? '…';
  }

  contarTipo(v: string): number | string {
    return this.resumen()?.tipos?.[v] ?? '…';
  }

  etiquetaSituacion(v: string | null | undefined): string {
    return (v && this.etiquetas[v]) || '—';
  }

  nombreCompleto(c: Cliente): string {
    return c.tipo_persona === 'juridica' ? c.razon_social || c.nombres : `${c.nombres} ${c.apellidos}`;
  }

  irANuevo(): void {
    this.router.navigate(['/dashboard/clientes/nuevo']);
  }

  irADetalle(c: Cliente): void {
    this.router.navigate(['/dashboard/clientes', c.id]);
  }
}