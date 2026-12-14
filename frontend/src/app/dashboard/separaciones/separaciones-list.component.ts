import { CommonModule } from '@angular/common';
import { Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, computed, effect, signal, untracked } from '@angular/core';
import { Subscription } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { SocketService } from '../../core/services/socket.service';
import { EstadoSeparacion, Proyecto, Separacion } from '../../core/models';
import { Pagina, PaginadorComponent } from '../../shared/paginador/paginador.component';

interface FacetasSeparaciones {
  todas: number;
  ejecutivos: { id: number; nombre: string; total: number }[];
}
interface RespuestaSeparaciones extends Pagina<Separacion> {
  facetas: FacetasSeparaciones;
}
type CampoOrden = 'lote' | 'cliente' | 'importe' | 'vencimiento' | 'estado';

@Component({
  selector: 'app-separaciones-list',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginadorComponent],
  templateUrl: './separaciones-list.component.html',
  styleUrl: './separaciones-list.component.css',
})
export class SeparacionesListComponent implements OnInit, OnDestroy {
  proyectos = signal<Proyecto[]>([]);

  /** Solo la página actual */
  separaciones = signal<Separacion[]>([]);
  total = signal(0);
  pagina = signal(1);
  porPagina = signal(20);
  facetas = signal<FacetasSeparaciones>({ todas: 0, ejecutivos: [] });
  cargando = signal(false);
  refrescando = signal(false);

  totalProyecto = computed(() => this.facetas().todas);

  // ---- Filtro por ejecutivo (quién generó la separación): el servidor cuenta ----
  ejecutivoFiltro = signal<number | 'todos'>('todos');
  ejecutivosKpi = computed(() => this.facetas().ejecutivos);

  // ---- Búsqueda y orden ----
  busqueda = signal('');
  orden = signal<{ campo: CampoOrden; dir: 'asc' | 'desc' } | null>(null);

  /** El servidor ya filtró y ordenó: aquí solo está la página actual */
  separacionesVista = computed(() => this.separaciones());

  @ViewChild('buscador') buscador?: ElementRef<HTMLInputElement>;

  idProyectoSeleccionado: number | null = null;
  filtroEstado: 'todos' | EstadoSeparacion = 'todos';

  readonly estados: { valor: EstadoSeparacion; etiqueta: string }[] = [
    { valor: 'pendiente_caja', etiqueta: 'Pendiente Caja' },
    { valor: 'pendiente_facturacion', etiqueta: 'Pendiente Facturación' },
    { valor: 'vigente', etiqueta: 'Vigente' },
    { valor: 'vencida', etiqueta: 'Vencida' },
    { valor: 'convertida', etiqueta: 'Convertida' },
    { valor: 'devolucion_pendiente', etiqueta: 'Devolución pendiente' },
    { valor: 'devuelta', etiqueta: 'Devuelta' },
    { valor: 'rechazada', etiqueta: 'Rechazada' },
    { valor: 'anulada', etiqueta: 'Anulada' },
  ];

  private req?: Subscription;
  private suscripcionSocket?: Subscription;
  private timerFiltros: any;
  private timerSocket: any;
  private efectoInicial = true;
  private ultimaBusqueda = '';

  /**
   * Cambio de búsqueda, ejecutivo u orden: recarga desde la página 1.
   * Escribir espera 300 ms; un clic (ejecutivo u orden) pide al instante.
   */
  private readonly recargarAlFiltrar = effect(() => {
    const b = this.busqueda();
    this.ejecutivoFiltro();
    this.orden();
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

  get hayFiltros(): boolean {
    return !!this.busqueda().trim() || this.ejecutivoFiltro() !== 'todos' || this.filtroEstado !== 'todos';
  }

  /** Atajo: la tecla "/" lleva el cursor al buscador */
  @HostListener('document:keydown', ['$event'])
  atajos(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null;
    const escribiendo = !!t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable);
    if (e.key === '/' && !escribiendo) {
      e.preventDefault();
      this.buscador?.nativeElement.focus();
    }
  }

  constructor(
    private api: ApiService,
    public auth: AuthService,
    private socket: SocketService,
    private router: Router
  ) {}

  ngOnInit(): void {
    this.api.get<Proyecto[]>('/proyectos').subscribe((proyectos) => {
      this.proyectos.set(proyectos);
      if (proyectos.length > 0) {
        this.idProyectoSeleccionado = proyectos[0].id;
        this.pedir(false);
      }
    });

    this.socket.conectar();
    this.suscripcionSocket = this.socket.onEvento.subscribe((evento) => {
      if (evento.evento === 'separacion:actualizada') {
        const data = evento.data as { id_proyecto?: number };
        if (Number(data?.id_proyecto) === Number(this.idProyectoSeleccionado)) this.recargarSilencioso();
      }
      // Respaldo: la notificación privada llega aunque tu token no tenga el proyecto en la sala
      if (evento.evento === 'notificacion:nueva') {
        const n = evento.data as { tipo?: string };
        if (String(n?.tipo ?? '').startsWith('separacion_')) this.recargarSilencioso();
      }
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.timerFiltros);
    clearTimeout(this.timerSocket);
    this.req?.unsubscribe();
    this.suscripcionSocket?.unsubscribe();
    this.socket.desconectar();
  }

  /** Junta ráfagas de eventos del socket en una sola petición */
  private recargarSilencioso(): void {
    clearTimeout(this.timerSocket);
    this.timerSocket = setTimeout(() => this.pedir(true), 250);
  }

  cambiarProyecto(): void {
    this.pagina.set(1);
    this.pedir(false);
  }

  cambiarFiltro(): void {
    this.pagina.set(1);
    this.pedir(false);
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

  /** Limpia búsqueda, ejecutivo y estado, y recarga una sola vez. */
  limpiarFiltros(): void {
    const cambianSignals = !!this.busqueda() || this.ejecutivoFiltro() !== 'todos';
    this.busqueda.set('');
    this.ejecutivoFiltro.set('todos');
    this.filtroEstado = 'todos';
    if (!cambianSignals) {
      this.pagina.set(1);
      this.pedir(false);
    }
  }

  limpiarBusqueda(): void {
    this.busqueda.set('');
    this.buscador?.nativeElement.focus();
  }

  private pedir(silencioso: boolean): void {
    if (!this.idProyectoSeleccionado) return;
    if (!silencioso) {
      if (this.separaciones().length === 0) this.cargando.set(true);
      else this.refrescando.set(true);
    }

    const o = this.orden();
    const params: Record<string, string | number> = {
      id_proyecto: Number(this.idProyectoSeleccionado),
      pagina: this.pagina(),
      por_pagina: this.porPagina(),
      orden: o?.campo ?? 'recientes',
      direccion: o?.dir ?? 'desc',
    };
    if (this.filtroEstado !== 'todos') params['estado'] = this.filtroEstado;
    const q = this.busqueda().trim();
    if (q) params['q'] = q;
    const ej = this.ejecutivoFiltro();
    if (ej !== 'todos') params['id_ejecutivo'] = ej;

    this.req?.unsubscribe();
    this.req = this.api.get<RespuestaSeparaciones>('/separaciones/paginado', params).subscribe({
      next: (res) => {
        this.separaciones.set(res.items);
        this.total.set(res.total);
        this.facetas.set(res.facetas);
        if (res.pagina !== this.pagina()) this.pagina.set(res.pagina);
        this.cargando.set(false);
        this.refrescando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.refrescando.set(false);
      },
    });
  }

  irAProformaRapida(): void {
    this.router.navigate(['/dashboard/separaciones/proformas'], {
      queryParams: { id_proyecto: this.idProyectoSeleccionado },
    });
  }

  irANueva(): void {
    this.router.navigate(['/dashboard/separaciones/nueva'], {
      queryParams: { id_proyecto: this.idProyectoSeleccionado },
    });
  }

  irADetalle(sep: Separacion): void {
    this.router.navigate(['/dashboard/separaciones', sep.id]);
  }

  etiquetaEstado(estado: EstadoSeparacion): string {
    return this.estados.find((e) => e.valor === estado)?.etiqueta ?? estado;
  }

  nombreCliente(sep: Separacion): string {
    return sep.cliente ? `${sep.cliente.nombres} ${sep.cliente.apellidos}`.trim() : '';
  }

  /** Si tu modelo usa otro nombre para el documento, cámbialo aquí */
  docCliente(sep: Separacion): string {
    return String((sep.cliente as any)?.numero_documento ?? '');
  }

  inicial(sep: Separacion): string {
    return (sep.cliente?.nombres ?? '?').trim().charAt(0).toUpperCase() || '?';
  }

  ordenarPor(campo: CampoOrden): void {
    const o = this.orden();
    if (!o || o.campo !== campo) this.orden.set({ campo, dir: 'asc' });
    else if (o.dir === 'asc') this.orden.set({ campo, dir: 'desc' });
    else this.orden.set(null);
  }

  dirOrden(campo: string): string {
    const o = this.orden();
    return o && o.campo === campo ? o.dir : '';
  }

  ariaSort(campo: string): 'ascending' | 'descending' | 'none' {
    const d = this.dirOrden(campo);
    return d === 'asc' ? 'ascending' : d === 'desc' ? 'descending' : 'none';
  }

  /** Aviso de vencimiento solo para separaciones vigentes */
  vencimientoInfo(sep: Separacion): { texto: string; clase: string } | null {
    if (sep.estado !== 'vigente') return null;
    const [y, m, d] = String(sep.fecha_vencimiento).slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return null;
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    const dias = Math.round((new Date(y, m - 1, d).getTime() - hoy.getTime()) / 86400000);
    if (dias < 0) return { texto: `Venció hace ${-dias} d`, clase: 'venc-mal' };
    if (dias === 0) return { texto: 'Vence hoy', clase: 'venc-alerta' };
    if (dias <= 3) return { texto: `Vence en ${dias} d`, clase: 'venc-alerta' };
    return { texto: `Faltan ${dias} d`, clase: 'venc-ok' };
  }
}