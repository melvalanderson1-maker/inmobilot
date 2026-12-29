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
interface ResumenPeriodo {
  n_contratos: number;
  monto: number;
  n_cancelan: number;
  monto_cancelan: number;
  desde: string | null;
  hasta: string;
  incluir_atrasadas: boolean;
}
type PeriodoCobranza = 'todos' | 'hoy' | 'semana' | 'este_mes' | 'prox_mes' | 'rango';
interface RespuestaCobranza extends Pagina<CobranzaFila> {
  kpis: KpisCobranza;
  periodo?: ResumenPeriodo | null;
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

  // ---- ¿Quién paga o cancela en un periodo? ----
  periodo = signal<PeriodoCobranza>('todos');
  rangoDesde = signal('');
  rangoHasta = signal('');
  incluirAtrasadas = signal(false);
  soloCancelan = signal(false);
  resumenPeriodo = signal<ResumenPeriodo | null>(null);

  readonly periodos: { clave: PeriodoCobranza; etiqueta: string }[] = [
    { clave: 'todos', etiqueta: 'Sin filtro de fecha' },
    { clave: 'hoy', etiqueta: 'Hoy' },
    { clave: 'semana', etiqueta: 'Próximos 7 días' },
    { clave: 'este_mes', etiqueta: 'Este mes' },
    { clave: 'prox_mes', etiqueta: 'Próximo mes' },
    { clave: 'rango', etiqueta: 'Elegir fechas' },
  ];

  private ymd(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  fechasPeriodo(): { desde: string; hasta: string } | null {
    const h = new Date();
    const a = h.getFullYear();
    const m = h.getMonth();
    switch (this.periodo()) {
      case 'hoy':
        return { desde: this.ymd(h), hasta: this.ymd(h) };
      case 'semana': {
        const f = new Date(h);
        f.setDate(f.getDate() + 6);
        return { desde: this.ymd(h), hasta: this.ymd(f) };
      }
      case 'este_mes':
        return { desde: this.ymd(new Date(a, m, 1)), hasta: this.ymd(new Date(a, m + 1, 0)) };
      case 'prox_mes':
        return { desde: this.ymd(new Date(a, m + 1, 1)), hasta: this.ymd(new Date(a, m + 2, 0)) };
      case 'rango':
        return this.rangoHasta() ? { desde: this.rangoDesde(), hasta: this.rangoHasta() } : null;
      default:
        return null;
    }
  }

  private fmtDma(iso: string): string {
    const [y, mo, d] = iso.split('-');
    return `${d}/${mo}/${y}`;
  }

  etiquetaPeriodo(): string {
    const f = this.fechasPeriodo();
    if (!f) return '';
    const p = this.periodo();
    const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    if (p === 'este_mes' || p === 'prox_mes') {
      const d = new Date(f.hasta + 'T00:00:00');
      return `en ${meses[d.getMonth()]} ${d.getFullYear()}`;
    }
    if (p === 'hoy') return 'hoy';
    if (p === 'semana') return 'en los próximos 7 días';
    return f.desde ? `del ${this.fmtDma(f.desde)} al ${this.fmtDma(f.hasta)}` : `hasta el ${this.fmtDma(f.hasta)}`;
  }

  elegirPeriodo(p: PeriodoCobranza): void {
    this.periodo.set(p);
    if (p === 'todos') {
      this.soloCancelan.set(false);
      this.incluirAtrasadas.set(false);
      this.resumenPeriodo.set(null);
    }
  }

  private req?: Subscription;
  private subSocket?: Subscription;
  private timer: any;
  private timerSocket: any;
  private efectoInicial = true;

  /** Cualquier cambio de filtro o búsqueda recarga desde la página 1 (con espera de 300 ms) */
  private readonly recargarAlFiltrar = effect(() => {
    this.filtro();
    this.busqueda();
    this.periodo();
    this.rangoDesde();
    this.rangoHasta();
    this.incluirAtrasadas();
    this.soloCancelan();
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
    const fp = this.fechasPeriodo();
    if (fp) {
      params['vence_hasta'] = fp.hasta;
      if (fp.desde) params['vence_desde'] = fp.desde;
      if (this.incluirAtrasadas()) params['incluir_atrasadas'] = 'true';
      if (this.soloCancelan()) params['solo_cancelan'] = 'true';
    }

    this.req?.unsubscribe();
    this.req = this.api.get<RespuestaCobranza>('/cobranza/paginado', params).subscribe({
      next: (r) => {
        this.filas.set(r.items);
        this.total.set(r.total);
        this.kpis.set(r.kpis);
        this.resumenPeriodo.set(r.periodo ?? null);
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