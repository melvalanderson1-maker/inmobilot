import { CommonModule } from '@angular/common';
import { Component, EventEmitter, HostListener, OnDestroy, OnInit, Output, signal } from '@angular/core';

import { NAVIDAD_DURACION_MS } from '../../core/config/navidad.config';

interface Copo { x: number; size: number; dur: number; delay: number; op: number; blur: number; }
interface Bokeh { x: number; y: number; size: number; dur: number; delay: number; color: string; }

@Component({
  selector: 'app-navidad-overlay',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="nv" [class.saliendo]="saliendo()" role="dialog" aria-label="Saludo navideño">

      <!-- Fondo: luces desenfocadas (bokeh) -->
      <div class="capa" aria-hidden="true">
        @for (b of bokehs; track $index) {
          <span class="bokeh"
            [style.left.%]="b.x" [style.top.%]="b.y"
            [style.width.px]="b.size" [style.height.px]="b.size"
            [style.background]="b.color"
            [style.animation-duration.s]="b.dur" [style.animation-delay.s]="b.delay"></span>
        }
      </div>

      <!-- Nieve -->
      <div class="capa" aria-hidden="true">
        @for (c of copos; track $index) {
          <span class="copo"
            [style.left.%]="c.x" [style.width.px]="c.size" [style.height.px]="c.size"
            [style.animation-duration.s]="c.dur" [style.animation-delay.s]="c.delay"
            [style.opacity]="c.op" [style.filter]="'blur(' + c.blur + 'px)'"></span>
        }
      </div>

      <div class="viñeta" aria-hidden="true"></div>
      <div class="grano" aria-hidden="true"></div>

      <!-- Escena -->
      <div class="escena">

        <!-- Personaje -->
        <div class="bot-wrap" aria-hidden="true">
          <div class="rayos"></div>

          <svg class="anillos" viewBox="0 0 200 200">
            <circle class="anillo-fino" cx="100" cy="100" r="96" />
            <circle class="anillo-punteado" cx="100" cy="100" r="88" />
          </svg>

          <svg class="bot" viewBox="0 0 220 280">
            <defs>
              <linearGradient id="nvRojo" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#d12f3a" /><stop offset="1" stop-color="#8f1a24" />
              </linearGradient>
              <linearGradient id="nvMetal" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stop-color="#f3f6fa" /><stop offset="1" stop-color="#aab6c4" />
              </linearGradient>
              <linearGradient id="nvBarba" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#ffffff" /><stop offset="1" stop-color="#dfe4ea" />
              </linearGradient>
              <linearGradient id="nvOro" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stop-color="#f6df9f" /><stop offset="1" stop-color="#c9962f" />
              </linearGradient>
              <radialGradient id="nvBrillo" cx=".5" cy=".5" r=".5">
                <stop offset="0" stop-color="#ffd98a" stop-opacity=".55" /><stop offset="1" stop-color="#ffd98a" stop-opacity="0" />
              </radialGradient>
            </defs>

            <ellipse cx="110" cy="268" rx="50" ry="6" fill="#000" opacity=".35" />
            <ellipse cx="110" cy="258" rx="34" ry="8" fill="url(#nvBrillo)" />

            <!-- Cuerpo -->
            <rect x="62" y="156" width="96" height="86" rx="28" fill="url(#nvRojo)" />
            <rect x="62" y="228" width="96" height="16" rx="8" fill="#f4f1ea" />
            <rect x="62" y="192" width="96" height="14" fill="#14110f" />
            <rect x="96" y="187" width="28" height="24" rx="4" fill="none" stroke="url(#nvOro)" stroke-width="4" />
            <circle class="led" cx="86" cy="174" r="3.5" fill="#ffd98a" />
            <circle class="led led2" cx="110" cy="174" r="3.5" fill="#ffd98a" />
            <circle class="led led3" cx="134" cy="174" r="3.5" fill="#ffd98a" />

            <!-- Brazo izquierdo -->
            <rect x="36" y="164" width="26" height="62" rx="13" fill="url(#nvRojo)" />
            <circle cx="49" cy="230" r="13" fill="#f4f1ea" />

            <!-- Brazo derecho (saluda) -->
            <g class="brazo">
              <rect x="158" y="164" width="26" height="62" rx="13" fill="url(#nvRojo)" />
              <circle cx="171" cy="230" r="13" fill="#f4f1ea" />
            </g>

            <!-- Cabeza -->
            <circle cx="56" cy="104" r="9" fill="#8f9bab" />
            <circle cx="164" cy="104" r="9" fill="#8f9bab" />
            <rect x="60" y="58" width="100" height="92" rx="30" fill="url(#nvMetal)" />

            <!-- Barba -->
            <path d="M64 116C70 152 150 152 156 116L156 140C150 180 70 180 64 140Z" fill="url(#nvBarba)" />

            <!-- Visor -->
            <rect x="72" y="82" width="76" height="38" rx="17" fill="#0f1a24" />
            <rect x="72" y="82" width="76" height="38" rx="17" fill="none" stroke="#ffffff" stroke-opacity=".12" />
            <circle class="ojo" cx="94" cy="98" r="7" fill="#ffd98a" />
            <circle class="ojo" cx="126" cy="98" r="7" fill="#ffd98a" />
            <path d="M98 110q12 7 24 0" fill="none" stroke="#ffd98a" stroke-width="2.5" stroke-linecap="round" />

            <!-- Bigote -->
            <ellipse cx="98" cy="128" rx="17" ry="8" fill="#fff" stroke="#dfe4ea" stroke-width="1.5" />
            <ellipse cx="122" cy="128" rx="17" ry="8" fill="#fff" stroke="#dfe4ea" stroke-width="1.5" />

            <!-- Gorro -->
            <path d="M60 70C60 22 112 6 150 38C158 46 160 58 160 70Z" fill="url(#nvRojo)" />
            <rect x="52" y="62" width="116" height="20" rx="10" fill="#f4f1ea" />
            <g class="pompon"><circle cx="152" cy="34" r="12" fill="#f4f1ea" /></g>
          </svg>
        </div>

        <!-- Texto -->
        <div class="texto">
          <p class="t-sup">El área de TI te desea una</p>

          <h1 class="t-titulo" aria-label="Feliz Navidad">
            <span class="linea linea-1" aria-hidden="true">
              @for (l of titulo1; track $index; let i = $index) {
                <span class="letra" [style.animation-delay.s]="1.7 + i * 0.08">{{ l }}</span>
              }
            </span>
            <span class="linea linea-2" aria-hidden="true">
              @for (l of titulo2; track $index; let i = $index) {
                <span class="letra" [style.animation-delay.s]="2.2 + i * 0.07">{{ l }}</span>
              }
            </span>
          </h1>

          <span class="t-linea" aria-hidden="true"></span>

          <p class="t-sub">y un próspero <strong>Año Nuevo</strong><span class="t-anio">2027</span></p>

          <!-- Iconos lineales -->
          <div class="iconos" aria-hidden="true">
            <span class="ico-item" style="--d:4.5s">
              <svg viewBox="0 0 48 48"><path d="M24 4l-9 12h5l-8 11h6l-9 12h30l-9-12h6l-8-11h5z" /><path d="M24 39v5" /></svg>
            </span>
            <span class="ico-item" style="--d:4.7s">
              <svg viewBox="0 0 48 48"><rect x="8" y="22" width="32" height="20" /><rect x="6" y="15" width="36" height="7" /><path d="M24 15v27" /><path d="M24 15c-3-8-11-8-9-3 1 3 6 3 9 3zM24 15c3-8 11-8 9-3-1 3-6 3-9 3z" /></svg>
            </span>
            <span class="ico-item" style="--d:4.9s">
              <svg viewBox="0 0 48 48"><path d="M20 4h8v6h-8z" /><circle cx="24" cy="28" r="15" /><path d="M10 26c8 5 20 5 28 0" /></svg>
            </span>
            <span class="ico-item" style="--d:5.1s">
              <svg viewBox="0 0 48 48"><path d="M24 6a3 3 0 0 1 3 3c7 2 10 8 10 15l3 7H8l3-7c0-7 3-13 10-15a3 3 0 0 1 3-3z" /><path d="M19 36a5 5 0 0 0 10 0" /></svg>
            </span>
            <span class="ico-item" style="--d:5.3s">
              <svg viewBox="0 0 48 48"><path d="M24 4l5.5 12.5 13.5 1.2-10.2 9 3.1 13.3L24 33l-11.9 7 3.1-13.3-10.2-9 13.5-1.2z" /></svg>
            </span>
            <span class="ico-item" style="--d:5.5s">
              <svg viewBox="0 0 48 48"><path d="M24 4v40M7 14l34 20M7 34l34-20" /><path d="M19 8l5 5 5-5M19 40l5-5 5 5" /></svg>
            </span>
            <span class="ico-item" style="--d:5.7s">
              <svg viewBox="0 0 48 48"><path d="M24 28C18 14 6 12 4 16c3 9 14 11 20 12z" /><path d="M24 28c6-14 18-16 20-12-3 9-14 11-20 12z" /><circle cx="21" cy="34" r="4" /><circle cx="29" cy="34" r="4" /></svg>
            </span>
          </div>

          <button type="button" class="continuar" (click)="continuar()">
            <span>Continuar</span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          </button>
        </div>
      </div>

      <!-- Barras de cine -->
      <div class="cine cine-sup" aria-hidden="true"></div>
      <div class="cine cine-inf" aria-hidden="true">
        <span class="progreso" [style.animation-duration.ms]="duracion"></span>
      </div>
    </div>
  `,
  styles: [`
    :host { position: fixed; inset: 0; z-index: 9999; display: block; }

    .nv {
      position: absolute; inset: 0; overflow: hidden;
      display: flex; align-items: center; justify-content: center;
      background:
        radial-gradient(ellipse 70% 60% at 30% 45%, #0e4a38 0%, transparent 70%),
        radial-gradient(ellipse 80% 70% at 75% 60%, #0a3a2c 0%, transparent 75%),
        linear-gradient(160deg, #06241c 0%, #041812 100%);
      font-family: -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      animation: nv-entrada 1s ease both;
    }
    .nv.saliendo { animation: nv-salida .75s ease forwards; }
    @keyframes nv-entrada { from { opacity: 0; } to { opacity: 1; } }
    @keyframes nv-salida { to { opacity: 0; transform: scale(1.04); filter: blur(6px); } }

    .capa { position: absolute; inset: 0; pointer-events: none; }

    /* Bokeh */
    .bokeh {
      position: absolute; border-radius: 50%; filter: blur(28px); opacity: 0;
      animation: nv-bokeh ease-in-out infinite;
    }
    @keyframes nv-bokeh {
      0%, 100% { opacity: .05; transform: translate(0, 0) scale(.9); }
      50%      { opacity: .3;  transform: translate(24px, -30px) scale(1.15); }
    }

    /* Nieve */
    .copo { position: absolute; top: -10px; border-radius: 50%; background: #fff; animation: nv-caida linear infinite; }
    @keyframes nv-caida {
      0%   { transform: translate3d(0, -4vh, 0); }
      50%  { transform: translate3d(22px, 52vh, 0); }
      100% { transform: translate3d(-14px, 108vh, 0); }
    }

    /* Acabado de cine */
    .viñeta { position: absolute; inset: 0; pointer-events: none; background: radial-gradient(ellipse at center, transparent 45%, rgba(0,0,0,.6) 100%); }
    .grano {
      position: absolute; inset: 0; pointer-events: none; opacity: .09; mix-blend-mode: overlay;
      background-image: url("data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
    }
    .cine { position: absolute; left: 0; right: 0; height: 7vh; background: #000; z-index: 5; }
    .cine-sup { top: 0; animation: nv-cine-sup 1.1s cubic-bezier(.7,0,.2,1) both; }
    .cine-inf { bottom: 0; animation: nv-cine-inf 1.1s cubic-bezier(.7,0,.2,1) both; }
    @keyframes nv-cine-sup { from { transform: translateY(-100%); } to { transform: none; } }
    @keyframes nv-cine-inf { from { transform: translateY(100%); } to { transform: none; } }
    .progreso {
      position: absolute; left: 0; top: 0; height: 2px; width: 100%;
      transform-origin: left; background: linear-gradient(90deg, #b3202a, #f0d58a);
      animation: nv-progreso linear forwards;
    }
    @keyframes nv-progreso { from { transform: scaleX(0); } to { transform: scaleX(1); } }

    /* Escena */
    .escena {
      position: relative; z-index: 3; width: 100%; max-width: 1240px; padding: 0 5vw;
      display: flex; flex-direction: row-reverse; align-items: center; justify-content: center;
      gap: clamp(32px, 7vw, 110px);
    }

    /* Personaje */
    .bot-wrap {
      position: relative; flex: none; width: clamp(190px, 24vw, 330px); aspect-ratio: 220 / 280;
      animation: nv-entra-bot 1.1s cubic-bezier(.16,1,.3,1) .5s both;
    }
    @keyframes nv-entra-bot { from { opacity: 0; transform: translateY(40px) scale(.94); } to { opacity: 1; transform: none; } }
    .bot { position: relative; width: 100%; height: 100%; overflow: visible; animation: nv-flota 4s ease-in-out 1.6s infinite; filter: drop-shadow(0 18px 30px rgba(0,0,0,.4)); }
    @keyframes nv-flota { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-10px); } }

    .rayos {
      position: absolute; inset: -45%; border-radius: 50%; opacity: .22;
      background: repeating-conic-gradient(from 0deg, rgba(240,213,138,.55) 0deg 4deg, transparent 4deg 18deg);
      -webkit-mask-image: radial-gradient(circle, #000 0%, transparent 62%);
              mask-image: radial-gradient(circle, #000 0%, transparent 62%);
      animation: nv-gira 60s linear infinite;
    }
    .anillos { position: absolute; inset: -14% -22%; width: 144%; height: auto; top: 50%; left: 50%; transform: translate(-50%, -50%); overflow: visible; }
    .anillo-fino { fill: none; stroke: #d9b25f; stroke-width: .6; stroke-dasharray: 700; stroke-dashoffset: 700; animation: nv-dibuja-anillo 2.2s ease .7s forwards; }
    .anillo-punteado { fill: none; stroke: #d9b25f; stroke-opacity: .5; stroke-width: .8; stroke-dasharray: 1 7; transform-origin: 100px 100px; animation: nv-gira 50s linear infinite; }
    @keyframes nv-dibuja-anillo { to { stroke-dashoffset: 0; } }
    @keyframes nv-gira { to { transform: rotate(360deg); } }

    .brazo { transform-origin: 171px 174px; animation: nv-saludo 1.2s ease-in-out 1.8s 5; }
    @keyframes nv-saludo { 0%, 100% { transform: rotate(0); } 30% { transform: rotate(-30deg); } 65% { transform: rotate(-10deg); } }
    .pompon { transform-origin: 150px 40px; animation: nv-balanceo 2.4s ease-in-out infinite; }
    @keyframes nv-balanceo { 0%, 100% { transform: rotate(-6deg); } 50% { transform: rotate(8deg); } }
    .ojo { transform-origin: center; transform-box: fill-box; animation: nv-parpadeo 4.5s infinite; }
    @keyframes nv-parpadeo { 0%, 92%, 100% { transform: scaleY(1); } 96% { transform: scaleY(.1); } }
    .led { animation: nv-led 1.8s ease-in-out infinite; }
    .led2 { animation-delay: .3s; } .led3 { animation-delay: .6s; }
    @keyframes nv-led { 0%, 100% { opacity: .25; } 50% { opacity: 1; } }

    /* Texto */
    .texto { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; }
    .t-sup {
      margin: 0 0 6px; font-size: clamp(12px, 1.3vw, 16px); letter-spacing: .38em; text-transform: uppercase;
      color: #d9b25f; font-weight: 600; opacity: 0; animation: nv-sube-texto 1s cubic-bezier(.16,1,.3,1) 1.2s forwards;
    }
    .t-titulo { margin: 0; font-family: 'Playfair Display', 'Cormorant Garamond', Georgia, 'Times New Roman', serif; font-weight: 700; line-height: .95; }
    .linea { display: block; overflow: hidden; padding: .06em .08em .16em; white-space: nowrap; }
    .linea-1 { font-size: clamp(54px, 10.5vw, 150px); color: #fbf7ee; font-weight: 400; letter-spacing: -.01em; }
    .linea-2 { font-size: clamp(60px, 12.5vw, 182px); font-style: italic; letter-spacing: -.02em; margin-top: -.06em; }
    .letra {
      display: inline-block; opacity: 0; transform: translateY(115%) rotate(5deg);
      animation: nv-letra 1s cubic-bezier(.16,1,.3,1) forwards;
    }
    .linea-2 .letra {
      background: linear-gradient(180deg, #fbeab4 0%, #e3bf63 45%, #b9872a 100%);
      -webkit-background-clip: text; background-clip: text;
      -webkit-text-fill-color: transparent; color: transparent;
      filter: drop-shadow(0 6px 22px rgba(217,178,95,.28));
    }
    @keyframes nv-letra { to { opacity: 1; transform: none; } }

    .t-linea {
      display: block; height: 1px; width: 0; margin: 14px 0 16px;
      background: linear-gradient(90deg, #d9b25f, rgba(217,178,95,0));
      animation: nv-linea 1.4s cubic-bezier(.16,1,.3,1) 3.4s forwards;
    }
    @keyframes nv-linea { to { width: min(420px, 70vw); } }

    .t-sub {
      margin: 0; font-size: clamp(18px, 2.6vw, 32px); font-weight: 300; letter-spacing: .02em; color: #e9e2d0;
      opacity: 0; animation: nv-sube-texto 1.1s cubic-bezier(.16,1,.3,1) 3.9s forwards;
    }
    .t-sub strong { font-weight: 600; color: #fff; }
    .t-anio { margin-left: 14px; padding-left: 14px; border-left: 1px solid rgba(217,178,95,.6); color: #d9b25f; font-weight: 500; letter-spacing: .2em; }
    @keyframes nv-sube-texto { from { opacity: 0; transform: translateY(14px); filter: blur(5px); } to { opacity: 1; transform: none; filter: blur(0); } }

    /* Iconos lineales */
    .iconos { display: flex; flex-wrap: wrap; gap: clamp(10px, 1.6vw, 20px); margin-top: 26px; }
    .ico-item {
      width: clamp(34px, 3.6vw, 46px); height: clamp(34px, 3.6vw, 46px); padding: 8px; border-radius: 50%;
      border: 1px solid rgba(217,178,95,.28); background: rgba(255,255,255,.03);
      display: inline-flex; align-items: center; justify-content: center;
      opacity: 0; animation: nv-aparece .6s ease var(--d) forwards;
    }
    .ico-item svg { width: 100%; height: 100%; fill: none; stroke: #e3bf63; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
    .ico-item svg * { stroke-dasharray: 300; stroke-dashoffset: 300; animation: nv-dibuja 1.8s ease var(--d) forwards; }
    @keyframes nv-aparece { to { opacity: 1; } }
    @keyframes nv-dibuja { to { stroke-dashoffset: 0; } }

    /* Botón */
    .continuar {
      margin-top: 30px; display: inline-flex; align-items: center; gap: 12px; padding: 12px 26px;
      border-radius: 999px; cursor: pointer; background: transparent; color: #e3bf63;
      border: 1px solid rgba(217,178,95,.55); font: 600 12px/1 inherit; letter-spacing: .22em; text-transform: uppercase;
      opacity: 0; animation: nv-sube-texto .9s ease 5.9s forwards; transition: background .25s, color .25s, gap .25s;
    }
    .continuar svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .continuar:hover { background: #e3bf63; color: #06241c; gap: 16px; }

    /* Móvil */
    @media (max-width: 820px) {
      .escena { flex-direction: column; gap: 18px; padding-top: 6vh; }
      .texto { align-items: center; text-align: center; }
      .bot-wrap { width: clamp(130px, 34vw, 190px); }
      .t-linea { margin-left: auto; margin-right: auto; background: linear-gradient(90deg, rgba(217,178,95,0), #d9b25f, rgba(217,178,95,0)); }
      .iconos { justify-content: center; margin-top: 18px; }
      .t-anio { display: block; margin: 8px 0 0; padding: 0; border: 0; }
    }

    /* Accesibilidad: sin movimiento */
    @media (prefers-reduced-motion: reduce) {
      .nv *, .nv { animation: none !important; }
      .letra, .t-sup, .t-sub, .continuar, .ico-item, .bot-wrap { opacity: 1 !important; transform: none !important; filter: none !important; }
      .ico-item svg * { stroke-dashoffset: 0 !important; }
      .t-linea { width: min(420px, 70vw); }
      .anillo-fino { stroke-dashoffset: 0; }
    }
  `],
})
export class NavidadOverlayComponent implements OnInit, OnDestroy {
  @Output() terminado = new EventEmitter<void>();

  duracion = NAVIDAD_DURACION_MS;
  titulo1 = 'Feliz'.split('');
  titulo2 = 'Navidad'.split('');
  copos: Copo[] = [];
  bokehs: Bokeh[] = [];
  saliendo = signal(false);

  private timerSalida: ReturnType<typeof setTimeout> | null = null;
  private timerFin: ReturnType<typeof setTimeout> | null = null;
  private emitido = false;

  ngOnInit(): void {
    const r = (min: number, max: number) => min + Math.random() * (max - min);

    this.copos = Array.from({ length: 60 }, () => {
      const size = r(1.5, 5.5);
      return { x: r(0, 100), size, dur: r(8, 16), delay: r(-16, 0), op: r(0.3, 0.9), blur: size > 3.8 ? 1.6 : 0 };
    });

    const colores = ['rgba(227,191,99,.55)', 'rgba(204,48,60,.45)', 'rgba(255,255,255,.35)', 'rgba(63,166,111,.4)'];
    this.bokehs = Array.from({ length: 12 }, (_, i) => ({
      x: r(-5, 95), y: r(-5, 90), size: r(70, 190), dur: r(7, 13), delay: r(-8, 0), color: colores[i % colores.length],
    }));

    this.timerSalida = setTimeout(() => this.saliendo.set(true), Math.max(0, NAVIDAD_DURACION_MS - 750));
    this.timerFin = setTimeout(() => this.emitir(), NAVIDAD_DURACION_MS);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.continuar();
  }

  continuar(): void {
    if (this.emitido) return;
    if (this.timerSalida) clearTimeout(this.timerSalida);
    if (this.timerFin) clearTimeout(this.timerFin);
    this.saliendo.set(true);
    this.timerFin = setTimeout(() => this.emitir(), 650);
  }

  private emitir(): void {
    if (this.emitido) return;
    this.emitido = true;
    this.terminado.emit();
  }

  ngOnDestroy(): void {
    if (this.timerSalida) clearTimeout(this.timerSalida);
    if (this.timerFin) clearTimeout(this.timerFin);
  }
}