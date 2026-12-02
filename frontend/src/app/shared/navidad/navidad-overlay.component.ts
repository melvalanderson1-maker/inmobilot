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

      <div class="vineta" aria-hidden="true"></div>
      <div class="grano" aria-hidden="true"></div>

      <!-- Escena -->
      <div class="escena">

        <!-- Papá Noel -->
        <div class="bot-wrap" aria-hidden="true">
          <div class="rayos"></div>

          <svg class="anillos" viewBox="0 0 200 200">
            <circle class="anillo-fino" cx="100" cy="100" r="96" />
            <circle class="anillo-punteado" cx="100" cy="100" r="88" />
          </svg>

          <svg class="bot" viewBox="0 0 260 350">
            <defs>
              <linearGradient id="nvRojo" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#e03a44" /><stop offset="1" stop-color="#a81f2b" />
              </linearGradient>
              <linearGradient id="nvRojoLado" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stop-color="#b8222d" /><stop offset=".5" stop-color="#e23c46" /><stop offset="1" stop-color="#b8222d" />
              </linearGradient>
              <radialGradient id="nvPiel" cx=".5" cy=".4" r=".65">
                <stop offset="0" stop-color="#fbd6b8" /><stop offset="1" stop-color="#eeb08d" />
              </radialGradient>
              <linearGradient id="nvBarba" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#ffffff" /><stop offset="1" stop-color="#e4e9ef" />
              </linearGradient>
              <linearGradient id="nvPeluche" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#ffffff" /><stop offset="1" stop-color="#e6ebf1" />
              </linearGradient>
              <linearGradient id="nvOro" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stop-color="#fbe8a8" /><stop offset="1" stop-color="#d09a2c" />
              </linearGradient>
            </defs>

            <!-- Sombra -->
            <ellipse cx="130" cy="342" rx="62" ry="7" fill="#000" opacity=".28" />

            <!-- Botas -->
            <rect x="76" y="316" width="50" height="24" rx="10" fill="#1b1512" />
            <rect x="134" y="316" width="50" height="24" rx="10" fill="#1b1512" />

            <!-- Abrigo -->
            <rect x="58" y="176" width="144" height="150" rx="52" fill="url(#nvRojoLado)" />
            <rect x="121" y="182" width="18" height="140" fill="url(#nvPeluche)" />
            <rect x="52" y="304" width="156" height="24" rx="12" fill="url(#nvPeluche)" />

            <!-- Cinturón -->
            <rect x="58" y="244" width="144" height="26" fill="#17110f" />
            <rect x="111" y="238" width="38" height="38" rx="6" fill="none" stroke="url(#nvOro)" stroke-width="5" />
            <rect x="119" y="246" width="22" height="22" rx="3" fill="url(#nvOro)" opacity=".35" />

            <!-- Brazo izquierdo -->
            <rect x="28" y="188" width="38" height="92" rx="19" fill="url(#nvRojoLado)" />
            <rect x="25" y="262" width="44" height="18" rx="9" fill="url(#nvPeluche)" />
            <circle cx="47" cy="292" r="16" fill="#1b1512" />

            <!-- Brazo derecho (saluda) -->
            <g class="brazo">
              <rect x="194" y="188" width="38" height="92" rx="19" fill="url(#nvRojoLado)" />
              <rect x="191" y="262" width="44" height="18" rx="9" fill="url(#nvPeluche)" />
              <circle cx="213" cy="292" r="16" fill="#1b1512" />
            </g>

            <!-- Cara -->
            <ellipse cx="84" cy="124" rx="8" ry="12" fill="#eaa786" />
            <ellipse cx="176" cy="124" rx="8" ry="12" fill="#eaa786" />
            <ellipse cx="130" cy="122" rx="48" ry="54" fill="url(#nvPiel)" />
            <circle cx="102" cy="136" r="11" fill="#f08a8a" opacity=".38" />
            <circle cx="158" cy="136" r="11" fill="#f08a8a" opacity=".38" />

            <!-- Ojos y cejas -->
            <g class="ojos">
              <ellipse cx="112" cy="114" rx="7" ry="6.5" fill="#fff" />
              <ellipse cx="148" cy="114" rx="7" ry="6.5" fill="#fff" />
              <circle cx="113" cy="114" r="4.2" fill="#2d6fa8" />
              <circle cx="149" cy="114" r="4.2" fill="#2d6fa8" />
              <circle cx="113" cy="114" r="2" fill="#10263c" />
              <circle cx="149" cy="114" r="2" fill="#10263c" />
              <circle cx="114.6" cy="112.4" r="1.2" fill="#fff" />
              <circle cx="150.6" cy="112.4" r="1.2" fill="#fff" />
            </g>
            <path d="M98 102q14-9 28-1" fill="none" stroke="#f1f4f8" stroke-width="7" stroke-linecap="round" />
            <path d="M134 101q14-8 28 1" fill="none" stroke="#f1f4f8" stroke-width="7" stroke-linecap="round" />

            <!-- Nariz -->
            <ellipse cx="130" cy="132" rx="11" ry="9.5" fill="#e79a7d" />
            <ellipse cx="127" cy="129" rx="4" ry="3" fill="#f6bba2" opacity=".8" />

            <!-- Barba -->
            <path d="M80 118C70 176 98 224 130 226C162 224 190 176 180 118C174 148 154 158 130 158C106 158 86 148 80 118Z" fill="url(#nvBarba)" />
            <path d="M100 176q8 20 20 28M160 176q-8 20-20 28M130 168v40" fill="none" stroke="#d3dae3" stroke-width="2" stroke-linecap="round" />

            <!-- Boca y bigote -->
            <path d="M118 160q12 9 24 0" fill="#b4454f" stroke="#b4454f" stroke-width="2" stroke-linecap="round" />
            <path d="M130 140C118 126 92 130 86 146C98 156 120 152 130 144C140 152 162 156 174 146C168 130 142 126 130 140Z" fill="url(#nvBarba)" stroke="#dfe5ec" stroke-width="1.2" />

            <!-- Gorro -->
            <path d="M80 80C76 28 128 6 168 30C192 44 202 64 204 80L184 88Z" fill="url(#nvRojo)" />
            <rect x="70" y="68" width="120" height="30" rx="15" fill="url(#nvPeluche)" />
            <g class="pompon"><circle cx="206" cy="84" r="16" fill="url(#nvPeluche)" /></g>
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

      <!-- Progreso (línea fina, sin barras) -->
      <span class="progreso" aria-hidden="true" [style.animation-duration.ms]="duracion"></span>
    </div>
  `,
  styles: [`
    :host {
      --oro: #f6d77f;
      --oro-fuerte: #e8b94a;
      position: fixed; inset: 0; z-index: 9999; display: block;
    }

    .nv {
      position: absolute; inset: 0; overflow: hidden;
      display: flex; align-items: center; justify-content: center;
      background:
        radial-gradient(ellipse 60% 55% at 22% 38%, #46c690 0%, transparent 70%),
        radial-gradient(ellipse 55% 55% at 88% 85%, rgba(224, 58, 68, .5) 0%, transparent 70%),
        radial-gradient(ellipse 50% 40% at 80% 10%, rgba(246, 215, 127, .28) 0%, transparent 70%),
        linear-gradient(160deg, #1a9566 0%, #0f7550 100%);
      font-family: -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      animation: nv-entrada 1s ease both;
    }
    .nv.saliendo { animation: nv-salida .75s ease forwards; }
    @keyframes nv-entrada { from { opacity: 0; } to { opacity: 1; } }
    @keyframes nv-salida { to { opacity: 0; transform: scale(1.04); filter: blur(6px); } }

    .capa { position: absolute; inset: 0; pointer-events: none; }

    /* Bokeh */
    .bokeh {
      position: absolute; border-radius: 50%; filter: blur(26px); opacity: 0;
      animation: nv-bokeh ease-in-out infinite;
    }
    @keyframes nv-bokeh {
      0%, 100% { opacity: .15; transform: translate(0, 0) scale(.9); }
      50%      { opacity: .5;  transform: translate(24px, -30px) scale(1.15); }
    }

    /* Nieve */
    .copo { position: absolute; top: -10px; border-radius: 50%; background: #fff; animation: nv-caida linear infinite; }
    @keyframes nv-caida {
      0%   { transform: translate3d(0, -4vh, 0); }
      50%  { transform: translate3d(22px, 52vh, 0); }
      100% { transform: translate3d(-14px, 108vh, 0); }
    }

    /* Acabado */
    .vineta { position: absolute; inset: 0; pointer-events: none; background: radial-gradient(ellipse at center, transparent 55%, rgba(0,40,25,.28) 100%); }
    .grano {
      position: absolute; inset: 0; pointer-events: none; opacity: .06; mix-blend-mode: overlay;
      background-image: url("data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
    }
    .progreso {
      position: absolute; left: 0; bottom: 0; height: 3px; width: 100%; z-index: 5;
      transform-origin: left; background: linear-gradient(90deg, #e03a44, var(--oro));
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
      position: relative; flex: none; width: clamp(210px, 26vw, 360px); aspect-ratio: 260 / 350;
      animation: nv-entra-bot 1.1s cubic-bezier(.16,1,.3,1) .5s both;
    }
    @keyframes nv-entra-bot { from { opacity: 0; transform: translateY(40px) scale(.94); } to { opacity: 1; transform: none; } }
    .bot { position: relative; width: 100%; height: 100%; overflow: visible; animation: nv-flota 4s ease-in-out 1.6s infinite; filter: drop-shadow(0 18px 26px rgba(0,50,30,.35)); }
    @keyframes nv-flota { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-10px); } }

    .rayos {
      position: absolute; inset: -45%; border-radius: 50%; opacity: .26;
      background: repeating-conic-gradient(from 0deg, rgba(255,235,170,.7) 0deg 4deg, transparent 4deg 18deg);
      -webkit-mask-image: radial-gradient(circle, #000 0%, transparent 62%);
              mask-image: radial-gradient(circle, #000 0%, transparent 62%);
      animation: nv-gira 60s linear infinite;
    }
    .anillos { position: absolute; width: 150%; height: auto; top: 50%; left: 50%; transform: translate(-50%, -50%); overflow: visible; }
    .anillo-fino { fill: none; stroke: var(--oro); stroke-width: .6; stroke-dasharray: 700; stroke-dashoffset: 700; animation: nv-dibuja-anillo 2.2s ease .7s forwards; }
    .anillo-punteado { fill: none; stroke: var(--oro); stroke-opacity: .7; stroke-width: .9; stroke-dasharray: 1 7; transform-origin: 100px 100px; animation: nv-gira 50s linear infinite; }
    @keyframes nv-dibuja-anillo { to { stroke-dashoffset: 0; } }
    @keyframes nv-gira { to { transform: rotate(360deg); } }

    .brazo { transform-origin: 213px 200px; animation: nv-saludo 1.2s ease-in-out 1.8s 5; }
    @keyframes nv-saludo { 0%, 100% { transform: rotate(0); } 30% { transform: rotate(-30deg); } 65% { transform: rotate(-10deg); } }
    .pompon { transform-origin: 190px 86px; animation: nv-balanceo 2.4s ease-in-out infinite; }
    @keyframes nv-balanceo { 0%, 100% { transform: rotate(-6deg); } 50% { transform: rotate(8deg); } }
    .ojos { transform-origin: 130px 114px; animation: nv-parpadeo 4.5s infinite; }
    @keyframes nv-parpadeo { 0%, 92%, 100% { transform: scaleY(1); } 96% { transform: scaleY(.1); } }

    /* Texto */
    .texto { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; }
    .t-sup {
      margin: 0 0 6px; font-size: clamp(12px, 1.3vw, 16px); letter-spacing: .38em; text-transform: uppercase;
      color: var(--oro); font-weight: 700; opacity: 0; animation: nv-sube-texto 1s cubic-bezier(.16,1,.3,1) 1.2s forwards;
    }
    .t-titulo { margin: 0; font-family: 'Playfair Display', 'Cormorant Garamond', Georgia, 'Times New Roman', serif; font-weight: 700; line-height: .95; }
    .linea { display: block; overflow: hidden; padding: .06em .08em .16em; white-space: nowrap; }
    .linea-1 { font-size: clamp(54px, 10.5vw, 150px); color: #fffdf6; font-weight: 400; letter-spacing: -.01em; text-shadow: 0 4px 24px rgba(0,60,35,.35); }
    .linea-2 { font-size: clamp(60px, 12.5vw, 182px); font-style: italic; letter-spacing: -.02em; margin-top: -.06em; }
    .letra {
      display: inline-block; opacity: 0; transform: translateY(115%) rotate(5deg);
      animation: nv-letra 1s cubic-bezier(.16,1,.3,1) forwards;
    }
    .linea-2 .letra {
      background: linear-gradient(180deg, #fff3c4 0%, #f6d77f 45%, #e3a838 100%);
      -webkit-background-clip: text; background-clip: text;
      -webkit-text-fill-color: transparent; color: transparent;
      filter: drop-shadow(0 6px 18px rgba(120,70,0,.3));
    }
    @keyframes nv-letra { to { opacity: 1; transform: none; } }

    .t-linea {
      display: block; height: 2px; width: 0; margin: 14px 0 16px;
      background: linear-gradient(90deg, var(--oro), rgba(246,215,127,0));
      animation: nv-linea 1.4s cubic-bezier(.16,1,.3,1) 3.4s forwards;
    }
    @keyframes nv-linea { to { width: min(420px, 70vw); } }

    .t-sub {
      margin: 0; font-size: clamp(18px, 2.6vw, 32px); font-weight: 300; letter-spacing: .02em; color: #fff;
      opacity: 0; animation: nv-sube-texto 1.1s cubic-bezier(.16,1,.3,1) 3.9s forwards;
    }
    .t-sub strong { font-weight: 700; color: #fff; }
    .t-anio { margin-left: 14px; padding-left: 14px; border-left: 1px solid rgba(246,215,127,.8); color: var(--oro); font-weight: 600; letter-spacing: .2em; }
    @keyframes nv-sube-texto { from { opacity: 0; transform: translateY(14px); filter: blur(5px); } to { opacity: 1; transform: none; filter: blur(0); } }

    /* Iconos lineales */
    .iconos { display: flex; flex-wrap: wrap; gap: clamp(10px, 1.6vw, 20px); margin-top: 26px; }
    .ico-item {
      width: clamp(34px, 3.6vw, 46px); height: clamp(34px, 3.6vw, 46px); padding: 8px; border-radius: 50%;
      border: 1px solid rgba(246,215,127,.5); background: rgba(255,255,255,.1);
      display: inline-flex; align-items: center; justify-content: center;
      opacity: 0; animation: nv-aparece .6s ease var(--d) forwards;
    }
    .ico-item svg { width: 100%; height: 100%; fill: none; stroke: var(--oro); stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
    .ico-item svg * { stroke-dasharray: 300; stroke-dashoffset: 300; animation: nv-dibuja 1.8s ease var(--d) forwards; }
    @keyframes nv-aparece { to { opacity: 1; } }
    @keyframes nv-dibuja { to { stroke-dashoffset: 0; } }

    /* Botón */
    .continuar {
      margin-top: 30px; display: inline-flex; align-items: center; gap: 12px; padding: 12px 26px;
      border-radius: 999px; cursor: pointer; background: rgba(255,255,255,.08); color: var(--oro);
      border: 1px solid rgba(246,215,127,.75); font: 700 12px/1 inherit; letter-spacing: .22em; text-transform: uppercase;
      opacity: 0; animation: nv-sube-texto .9s ease 5.9s forwards; transition: background .25s, color .25s, gap .25s;
    }
    .continuar svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .continuar:hover { background: var(--oro); color: #0b5a3d; gap: 16px; }

    /* Móvil */
    @media (max-width: 820px) {
      .escena { flex-direction: column; gap: 18px; padding-top: 3vh; }
      .texto { align-items: center; text-align: center; }
      .bot-wrap { width: clamp(140px, 36vw, 200px); }
      .t-linea { margin-left: auto; margin-right: auto; background: linear-gradient(90deg, rgba(246,215,127,0), var(--oro), rgba(246,215,127,0)); }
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

    this.copos = Array.from({ length: 70 }, () => {
      const size = r(1.5, 6);
      return { x: r(0, 100), size, dur: r(8, 16), delay: r(-16, 0), op: r(0.45, 0.95), blur: size > 4 ? 1.6 : 0 };
    });

    const colores = ['rgba(246,215,127,.7)', 'rgba(235,70,82,.6)', 'rgba(255,255,255,.5)', 'rgba(120,230,170,.55)'];
    this.bokehs = Array.from({ length: 14 }, (_, i) => ({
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