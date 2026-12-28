import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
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

@Component({
  selector: 'app-clientes-list',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginadorComponent],
  templateUrl: './clientes-list.component.html',
  styleUrl: './clientes-list.component.css',
})
export class ClientesListComponent implements OnInit, OnDestroy {
  clientes = signal<Cliente[]>([]);
  total = signal(0);
  pagina = signal(1);
  porPagina = signal(20);
  cargando = signal(false);
  refrescando = signal(false);
  resumen = signal<ResumenClientes | null>(null);

  busqueda = '';
  filtroTipo: 'todos' | 'natural' | 'juridica' = 'todos';
  /** '' = todos los ejecutivos, o el id del ejecutivo elegido */
  filtroEjecutivo = '';
  /** '' = todas las situaciones */
  filtroSituacion = '';
  filtroActivo: '' | 'true' | 'false' = '';
  fechaDesde = '';
  fechaHasta = '';
  orden: 'recientes' | 'antiguos' | 'nombre' = 'recientes';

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

  private req?: Subscription;
  private reqResumen?: Subscription;
  private timer: any;

  constructor(private router: Router, private api: ApiService, private auth: AuthService) {}

  get esEjecutivo(): boolean {
    return this.auth.usuario()?.rol?.clave === 'ejecutivo_ventas';
  }

  get hayFiltros(): boolean {
    return !!(
      this.busqueda.trim() || this.filtroTipo !== 'todos' || this.filtroSituacion || this.filtroActivo ||
      this.fechaDesde || this.fechaHasta || this.filtroEjecutivo !== this.ejecutivoPorDefecto
    );
  }

  /** El ejecutivo de ventas entra viendo sus clientes; los demás roles, todos. */
  private get ejecutivoPorDefecto(): string {
    const id = this.auth.usuario()?.id;
    return this.esEjecutivo && id ? String(id) : '';
  }

  ngOnInit(): void {
    this.filtroEjecutivo = this.ejecutivoPorDefecto;
    this.cargar();
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
    this.req?.unsubscribe();
    this.reqResumen?.unsubscribe();
  }

  /** Cambió un filtro: vuelve a la página 1 y refresca lista + contadores */
  cargar(): void {
    clearTimeout(this.timer);
    this.pagina.set(1);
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
    this.cargar();
  }

  limpiarFiltros(): void {
    this.busqueda = '';
    this.filtroTipo = 'todos';
    this.filtroSituacion = '';
    this.filtroActivo = '';
    this.fechaDesde = '';
    this.fechaHasta = '';
    this.orden = 'recientes';
    this.filtroEjecutivo = this.ejecutivoPorDefecto;
    this.cargar();
  }

  irAPagina(n: number): void {
    this.pagina.set(n);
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
    return p;
  }

  private pedir(): void {
    if (this.clientes().length === 0) this.cargando.set(true);
    else this.refrescando.set(true);

    const params = { ...this.filtros(), orden: this.orden, pagina: this.pagina(), por_pagina: this.porPagina() };

    this.req?.unsubscribe();
    this.req = this.api.get<Pagina<Cliente>>('/clientes/paginado', params).subscribe({
      next: (r) => {
        this.clientes.set(r.items);
        this.total.set(r.total);
        if (r.pagina !== this.pagina()) this.pagina.set(r.pagina);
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

  contarSituacion(v: string): number | string {
    return this.resumen()?.situaciones?.[v || 'todos'] ?? '…';
  }

  elegirTipo(v: 'todos' | 'natural' | 'juridica'): void {
    this.filtroTipo = v;
    this.cargar();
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