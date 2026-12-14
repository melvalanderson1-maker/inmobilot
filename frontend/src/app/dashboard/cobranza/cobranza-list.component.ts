import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, effect, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';

import { ApiService } from '../../core/services/api.service';
import { SocketService } from '../../core/services/socket.service';
import { CobranzaFila, Proyecto } from '../../core/models';
import { Pagina, PaginadorComponent } from '../../shared/paginador/paginador.component';

type FiltroCobranza = 'todos' | 'vencidos' | 'al_dia' | 'cancelados';
type VistaCobranza = 'lista' | 'cards';

interface KpisCobranza {
  por_cobrar: number;
  vencido: number;
  con_atraso: number;
  activos: number;
}
interface RespuestaCobranza extends Pagina<CobranzaFila> {
  kpis: KpisCobranza;
}

const CLAVE_VISTA = 'cobranza_vista';

@Component({
  selector: 'app-cobranza-list',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginadorComponent],
  templateUrl: './cobranza-list.component.html',
  styleUrl: './cobranza-list.component.css',
})
export class CobranzaListComponent implements OnInit, OnDestroy {
  proyectos = signal<Proyecto[]>([]);
  idProyecto: number | null = null;

  /** Solo la página actual */
  filas = signal<CobranzaFila[]>([]);
  total = signal(0);
  pagina = signal(1);
  porPagina = signal(20);
  kpis = signal<KpisCobranza>({ por_cobrar: 0, vencido: 0, con_atraso: 0, activos: 0 });

  cargando = signal(false);
  refrescando = signal(false);
  filtro = signal<FiltroCobranza>('todos');
  busqueda = signal('');

  // Vista: lista por defecto; se recuerda la última elegida
  vista = signal<VistaCobranza>(this.vistaGuardada());

  filtros: { valor: FiltroCobranza; etiqueta: string }[] = [
    { valor: 'todos', etiqueta: 'Todos' },
    { valor: 'vencidos', etiqueta: 'Con atraso' },
    { valor: 'al_dia', etiqueta: 'Al día' },
    { valor: 'cancelados', etiqueta: 'Cancelados' },
  ];

  /** El servidor ya filtró: aquí solo está la página actual */
  filtradas = computed(() => this.filas());

  kpiPorCobrar = computed(() => Number(this.kpis().por_cobrar));
  kpiVencido = computed(() => Number(this.kpis().vencido));
  kpiConAtraso = computed(() => Number(this.kpis().con_atraso));
  kpiActivos = computed(() => Number(this.kpis().activos));

  private req?: Subscription;
  private subSocket?: Subscription;
  private timer: any;
  private timerSocket: any;
  private efectoInicial = true;

  /** Cualquier cambio de filtro o búsqueda recarga desde la página 1 (con espera de 300 ms) */
  private readonly recargarAlFiltrar = effect(() => {
    this.filtro();
    this.busqueda();
    untracked(() => {
      if (this.efectoInicial) {
        this.efectoInicial = false;
        return;
      }
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.pagina.set(1);
        this.pedir(false);
      }, 300);
    });
  });

  constructor(private api: ApiService, private socket: SocketService, private router: Router) {}

  ngOnInit(): void {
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
        this.timerSocket = setTimeout(() => this.cargar(true), 250);
      }
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
    clearTimeout(this.timerSocket);
    this.req?.unsubscribe();
    this.subSocket?.unsubscribe();
    this.socket.desconectar();
  }

  /** Recarga. Si no es silenciosa, vuelve a la página 1 (cambio de proyecto) */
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
      if (this.filas().length === 0) this.cargando.set(true);
      else this.refrescando.set(true);
    }

    const params: Record<string, string | number> = {
      id_proyecto: this.idProyecto,
      filtro: this.filtro(),
      pagina: this.pagina(),
      por_pagina: this.porPagina(),
    };
    const q = this.busqueda().trim();
    if (q) params['q'] = q;

    this.req?.unsubscribe();
    this.req = this.api.get<RespuestaCobranza>('/cobranza/paginado', params).subscribe({
      next: (r) => {
        this.filas.set(r.items);
        this.total.set(r.total);
        this.kpis.set(r.kpis);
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

  cambiarVista(v: VistaCobranza): void {
    this.vista.set(v);
    try {
      localStorage.setItem(CLAVE_VISTA, v);
    } catch {
      /* almacenamiento no disponible: se ignora */
    }
  }

  private vistaGuardada(): VistaCobranza {
    try {
      return localStorage.getItem(CLAVE_VISTA) === 'cards' ? 'cards' : 'lista';
    } catch {
      return 'lista';
    }
  }

  pagadoTotal(f: CobranzaFila): number {
    return Number(f.inicial_pagado ?? 0) + Number(f.total_pagado ?? 0);
  }

  abrirContrato(f: CobranzaFila): void {
    this.router.navigate(['/dashboard/contratos'], { queryParams: { abrir: f.id_contrato, origen: 'cobranza' } });
  }

  waUrl(telefono?: string): string | null {
    const digitos = (telefono ?? '').replace(/\D/g, '');
    if (digitos.length === 9) return `https://wa.me/51${digitos}`;
    if (digitos.length >= 11) return `https://wa.me/${digitos}`;
    return null;
  }
}