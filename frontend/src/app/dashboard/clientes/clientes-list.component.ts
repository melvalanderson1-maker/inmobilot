import { CommonModule } from '@angular/common';
import { Component, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { ClienteService } from '../../core/services/cliente.service';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { Cliente } from '../../core/models';

@Component({
  selector: 'app-clientes-list',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './clientes-list.component.html',
  styleUrl: './clientes-list.component.css',
})
export class ClientesListComponent implements OnInit {
  clientes = signal<Cliente[]>([]);
  cargando = signal(false);
  busqueda = '';
  filtroTipo: 'todos' | 'natural' | 'juridica' = 'todos';
  /** '' = todos, 'mios' = los que registré yo, o el id de un usuario */
  filtroCreador = '';
  creadores = signal<{ id: number; nombre: string }[]>([]);

  constructor(
    private clienteService: ClienteService,
    private router: Router,
    private api: ApiService,
    private auth: AuthService
  ) {}

  get esEjecutivo(): boolean {
    return this.auth.usuario()?.rol?.clave === 'ejecutivo_ventas';
  }

  ngOnInit(): void {
    if (!this.esEjecutivo) {
      this.api.get<{ id: number; nombre: string }[]>('/clientes/creadores').subscribe((l) => this.creadores.set(l));
    }
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    const filtros: Record<string, string | number> = {};
    if (this.busqueda.trim()) filtros['busqueda'] = this.busqueda.trim();
    if (this.filtroTipo !== 'todos') filtros['tipo_persona'] = this.filtroTipo;
    if (this.filtroCreador === 'mios') filtros['solo_mios'] = 'true';
    else if (this.filtroCreador) filtros['id_usuario'] = Number(this.filtroCreador);

    this.clienteService.listar(filtros as any).subscribe({
      next: (res) => {
        this.clientes.set(res);
        this.cargando.set(false);
      },
      error: () => this.cargando.set(false),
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