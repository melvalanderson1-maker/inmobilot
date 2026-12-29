import { CommonModule } from '@angular/common';
import {
  AfterViewInit, Component, ElementRef, EventEmitter, HostListener, Input,
  OnDestroy, Output, ViewChild, computed, signal,
} from '@angular/core';

import { LotePublico } from '../../../core/models';

type Punto = { x: number; y: number };
type Vista = { x: number; y: number; z: number };

const ZOOM_MAXIMO = 6; // veces sobre la vista "plano completo"

@Component({
  selector: 'app-mapa-lotes',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './mapa-lotes.component.html',
  styleUrl: './mapa-lotes.component.css',
})
export class MapaLotesComponent implements AfterViewInit, OnDestroy {
  private _lotes = signal<LotePublico[]>([]);

  // Con setter para que los cambios en tiempo real (socket) refresquen el mapa y la card
  @Input() set lotes(valor: LotePublico[]) { this._lotes.set(valor ?? []); }
  @Input() imagenUrl: string | null = null;
  @Input() nombreProyecto = '';
  @Input() ubicacion = '';
  @Input() resolverImagenes: (lote: LotePublico) => string[] = () => [];

  @Output() cerrar = new EventEmitter<void>();
  @Output() meInteresa = new EventEmitter<LotePublico>();
  @Output() verDetalle = new EventEmitter<LotePublico>();
  @Output() verEnCatalogo = new EventEmitter<LotePublico>();

  @ViewChild('visor', { static: true }) visor!: ElementRef<HTMLElement>;

  readonly estados = [
    { valor: 'libre', etiqueta: 'Disponible' },
    { valor: 'separado', etiqueta: 'Separado' },
    { valor: 'vendido', etiqueta: 'Vendido' },
  ];

  // Tamaño real del plano y del área visible
  plano = signal({ w: 0, h: 0 });
  private caja = signal({ w: 0, h: 0 });

  vista = signal<Vista>({ x: 0, y: 0, z: 1 });
  animado = signal(false);
  arrastrando = signal(false);

  private idSeleccionado = signal<number | null>(null);
  private idHover = signal<number | null>(null);
  filtro = signal<string | null>(null);
  indiceFoto = signal(0);

  seleccionado = computed(() => this._lotes().find((l) => l.id === this.idSeleccionado()) ?? null);

  visibles = computed(() => {
    const f = this.filtro();
    return f ? this._lotes().filter((l) => l.estado === f) : this._lotes();
  });

  private zoomMinimo = computed(() => {
    const p = this.plano();
    const c = this.caja();
    return p.w && c.w ? Math.min(c.w / p.w, c.h / p.h) : 1;
  });

  nivel = computed(() => this.vista().z / this.zoomMinimo());
  porcentaje = computed(() => Math.round(this.nivel() * 100));
  enMinimo = computed(() => this.nivel() <= 1.001);
  enMaximo = computed(() => this.nivel() >= ZOOM_MAXIMO - 0.001);

  // El tooltip vive fuera del plano: así no se agranda ni se pixela con el zoom
  tooltip = computed(() => {
    const lote = this._lotes().find((l) => l.id === this.idHover());
    if (!lote || this.arrastrando()) return null;
    const { x, y } = this.enPantalla(lote, this.vista());
    const ancho = this.caja().w;
    return {
      lote,
      x: Math.min(Math.max(x, 100), Math.max(100, ancho - 100)),
      y,
      abajo: y < 150,
    };
  });

  private punteros = new Map<number, Punto>();
  private inicio: Punto = { x: 0, y: 0 };
  private seMovio = false;
  private observador?: ResizeObserver;
  private overflowPrevio = '';

  ngAfterViewInit(): void {
    this.overflowPrevio = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; // la página de atrás no se desplaza
    this.observador = new ResizeObserver(() => this.alRedimensionar());
    this.observador.observe(this.visor.nativeElement);
  }

  ngOnDestroy(): void {
    this.observador?.disconnect();
    document.body.style.overflow = this.overflowPrevio;
  }

  // ---------- Datos ----------

  posicion(lote: LotePublico): Punto {
    const l = lote as any;
    return { x: Number(l.mapa_x), y: Number(l.mapa_y) };
  }

  contar(estado: string): number {
    return this._lotes().filter((l) => l.estado === estado).length;
  }

  etiquetaEstado(estado: string): string {
    return this.estados.find((e) => e.valor === estado)?.etiqueta ?? estado;
  }

  fotos(lote: LotePublico): string[] {
    return this.resolverImagenes(lote);
  }

  servicios(lote: LotePublico): string[] {
    const nombres: Record<string, string> = { agua: 'Agua', desague: 'Desagüe', luz: 'Luz', internet: 'Internet' };
    return Object.entries(lote.servicios ?? {})
      .filter(([, activo]) => activo)
      .map(([clave]) => nombres[clave] ?? clave);
  }

  moverFoto(paso: number, total: number): void {
    this.indiceFoto.update((i) => (i + paso + total) % total);
  }

  alternarFiltro(estado: string): void {
    this.filtro.update((f) => (f === estado ? null : estado));
    this.idHover.set(null);
    if (this.seleccionado() && this.filtro() && this.seleccionado()!.estado !== this.filtro()) {
      this.cerrarPanel();
    }
  }

  // ---------- Selección ----------

  seleccionar(lote: LotePublico, evento: MouseEvent): void {
    evento.stopPropagation();
    // detail === 0 significa que se activó con el teclado
    if (this.seMovio && evento.detail !== 0) return;
    this.idSeleccionado.set(lote.id);
    this.idHover.set(null);
    this.indiceFoto.set(0);
    // Espera a que la card ocupe su espacio y recién centra el lote
    setTimeout(() => this.enfocar(lote), 60);
  }

  /** Devuelve true si había una card abierta (lo usa la tecla Escape). */
  cerrarPanel(): boolean {
    if (this.idSeleccionado() === null) return false;
    this.idSeleccionado.set(null);
    return true;
  }

  mostrarTooltip(lote: LotePublico, evento: PointerEvent): void {
    if (evento.pointerType === 'mouse') this.idHover.set(lote.id);
  }

  enfocarTeclado(lote: LotePublico, evento: FocusEvent): void {
    if ((evento.target as HTMLElement).matches(':focus-visible')) this.idHover.set(lote.id);
  }

  ocultarTooltip(): void {
    this.idHover.set(null);
  }

  private enfocar(lote: LotePublico): void {
    this.medir();
    const c = this.caja();
    const v = this.vista();
    // En pantallas chicas acercamos para que las banderas no queden amontonadas
    const z = c.w < 700 ? Math.max(v.z, this.zoomMinimo() * 2.2) : v.z;
    const p = this.posicion(lote);
    this.aplicar(
      {
        x: c.w / 2 - (p.x / 100) * this.plano().w * z,
        y: c.h / 2 - (p.y / 100) * this.plano().h * z,
        z,
      },
      true
    );
  }

  private enPantalla(lote: LotePublico, v: Vista): Punto {
    const p = this.posicion(lote);
    return {
      x: v.x + (p.x / 100) * this.plano().w * v.z,
      y: v.y + (p.y / 100) * this.plano().h * v.z,
    };
  }

  // ---------- Zoom y arrastre ----------

  alCargarImagen(evento: Event): void {
    const img = evento.target as HTMLImageElement;
    this.plano.set({ w: img.naturalWidth || 1200, h: img.naturalHeight || 800 });
    this.medir();
    this.ajustar(false);
  }

  private medir(): void {
    const el = this.visor.nativeElement;
    this.caja.set({ w: el.clientWidth, h: el.clientHeight });
  }

  private alRedimensionar(): void {
    if (!this.plano().w) return this.medir();
    // Conserva el mismo nivel de zoom y el mismo centro al girar el celular o abrir la card
    const antes = this.caja();
    const v = this.vista();
    const nivel = this.nivel();
    const centro = { x: (antes.w / 2 - v.x) / v.z, y: (antes.h / 2 - v.y) / v.z };
    this.medir();
    const c = this.caja();
    const z = this.zoomMinimo() * nivel;
    this.aplicar({ x: c.w / 2 - centro.x * z, y: c.h / 2 - centro.y * z, z }, false);
  }

  /** Limita el zoom y evita que el plano se salga de la pantalla. */
  private aplicar(v: Vista, animar: boolean): void {
    const c = this.caja();
    const p = this.plano();
    const min = this.zoomMinimo();
    const z = Math.min(Math.max(v.z, min), min * ZOOM_MAXIMO);
    const limitar = (pos: number, visor: number, contenido: number) =>
      contenido <= visor ? (visor - contenido) / 2 : Math.min(0, Math.max(visor - contenido, pos));
    this.animado.set(animar);
    this.vista.set({ x: limitar(v.x, c.w, p.w * z), y: limitar(v.y, c.h, p.h * z), z });
  }

  /** Zoom manteniendo fijo el punto (cursor o centro de los dedos). */
  private zoomEn(punto: Punto, factor: number, animar: boolean): void {
    const v = this.vista();
    const min = this.zoomMinimo();
    const z = Math.min(Math.max(v.z * factor, min), min * ZOOM_MAXIMO);
    const k = z / v.z;
    this.aplicar({ x: punto.x - (punto.x - v.x) * k, y: punto.y - (punto.y - v.y) * k, z }, animar);
  }

  zoomBoton(factor: number): void {
    const c = this.caja();
    this.zoomEn({ x: c.w / 2, y: c.h / 2 }, factor, true);
  }

  ajustar(animar = true): void {
    this.aplicar({ x: 0, y: 0, z: this.zoomMinimo() }, animar);
  }

  private relativo(e: { clientX: number; clientY: number }): Punto {
    const r = this.visor.nativeElement.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private esControl(e: Event): boolean {
    return !!(e.target as HTMLElement).closest('[data-control]');
  }

  alGirarRueda(e: WheelEvent): void {
    e.preventDefault();
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    const sensibilidad = e.ctrlKey ? 0.01 : 0.0016; // ctrlKey = pellizco en touchpad
    this.zoomEn(this.relativo(e), Math.exp(-delta * sensibilidad), false);
  }

  alDobleClic(e: MouseEvent): void {
    if (this.esControl(e)) return;
    this.zoomEn(this.relativo(e), 1.8, true);
  }

  alPresionar(e: PointerEvent): void {
    if (this.esControl(e) || e.button > 0) return;
    if (this.punteros.size === 0) {
      this.seMovio = false;
      this.inicio = { x: e.clientX, y: e.clientY };
    }
    this.punteros.set(e.pointerId, this.relativo(e));
  }

  @HostListener('window:pointermove', ['$event'])
  alMover(e: PointerEvent): void {
    const anterior = this.punteros.get(e.pointerId);
    if (!anterior) return;
    const actual = this.relativo(e);
    const antes = [...this.punteros.values()];
    this.punteros.set(e.pointerId, actual);

    // Tolerancia: un clic o toque tembloroso no cuenta como arrastre
    if (!this.seMovio && this.punteros.size === 1 &&
        Math.hypot(e.clientX - this.inicio.x, e.clientY - this.inicio.y) < 6) return;

    this.seMovio = true;
    this.arrastrando.set(true);
    const v = this.vista();

    if (this.punteros.size === 1) {
      this.aplicar({ x: v.x + actual.x - anterior.x, y: v.y + actual.y - anterior.y, z: v.z }, false);
    } else if (this.punteros.size === 2) {
      const [a1, a2] = antes;
      const [b1, b2] = [...this.punteros.values()];
      const medioA = { x: (a1.x + a2.x) / 2, y: (a1.y + a2.y) / 2 };
      const medioB = { x: (b1.x + b2.x) / 2, y: (b1.y + b2.y) / 2 };
      const distA = Math.hypot(a2.x - a1.x, a2.y - a1.y);
      const distB = Math.hypot(b2.x - b1.x, b2.y - b1.y);
      this.aplicar({ x: v.x + medioB.x - medioA.x, y: v.y + medioB.y - medioA.y, z: v.z }, false);
      if (distA > 0) this.zoomEn(medioB, distB / distA, false);
    }
  }

  @HostListener('window:pointerup', ['$event'])
  @HostListener('window:pointercancel', ['$event'])
  alSoltar(e: PointerEvent): void {
    this.punteros.delete(e.pointerId);
    if (this.punteros.size === 0) this.arrastrando.set(false);
  }

  @HostListener('window:keydown', ['$event'])
  alTeclear(e: KeyboardEvent): void {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    if (e.key === '+' || e.key === '=') this.zoomBoton(1.5);
    if (e.key === '-') this.zoomBoton(1 / 1.5);
    if (e.key === '0') this.ajustar();
  }
}