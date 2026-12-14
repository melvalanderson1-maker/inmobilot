import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { Cliente } from '../../core/models';
import { Pagina, PaginadorComponent } from '../../shared/paginador/paginador.component';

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

  busqueda = '';
  filtroTipo: 'todos' | 'natural' | 'juridica' = 'todos';
  /** '' = todos, 'mios' = los que registré yo, o el id de un usuario */
  filtroCreador = '';
  creadores = signal<{ id: number; nombre: string }[]>([]);

  private req?: Subscription;
  private timer: any;

  constructor(private router: Router, private api: ApiService, private auth: AuthService) {}

  get esEjecutivo(): boolean {
    return this.auth.usuario()?.rol?.clave === 'ejecutivo_ventas';
  }

  ngOnInit(): void {
    if (!this.esEjecutivo) {
      this.api.get<{ id: number; nombre: string }[]>('/clientes/creadores').subscribe((l) => this.creadores.set(l));
    }
    this.cargar();
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
    this.req?.unsubscribe();
  }

  /** Cambió un filtro: vuelve a la página 1 */
  cargar(): void {
    clearTimeout(this.timer);
    this.pagina.set(1);
    this.pedir();
  }

  /** Búsqueda mientras se escribe, con espera de 300 ms */
  alEscribir(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.cargar(), 300);
  }

  irAPagina(n: number): void {
    this.pagina.set(n);
    this.pedir();
  }

  cambiarTamano(n: number): void {
    this.porPagina.set(n);
    this.cargar();
  }

  private pedir(): void {
    if (this.clientes().length === 0) this.cargando.set(true);
    else this.refrescando.set(true);

    const params: Record<string, string | number> = { pagina: this.pagina(), por_pagina: this.porPagina() };
    if (this.busqueda.trim()) params['busqueda'] = this.busqueda.trim();
    if (this.filtroTipo !== 'todos') params['tipo_persona'] = this.filtroTipo;
    if (this.filtroCreador === 'mios') params['solo_mios'] = 'true';
    else if (this.filtroCreador) params['id_usuario'] = Number(this.filtroCreador);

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