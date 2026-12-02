import { CommonModule } from '@angular/common';
import { Component, EventEmitter, OnDestroy, OnInit, Output } from '@angular/core';

import { NAVIDAD_DURACION_MS } from '../../core/config/navidad.config';

interface Copo { x: number; size: number; dur: number; delay: number; op: number; }
interface Chispa { x: number; y: number; size: number; delay: number; color: string; }

@Component({
  selector: 'app-navidad-overlay',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="nv" role="dialog" aria-label="Saludo navideño">
      <!-- Nieve -->
      <div class="nv-nieve" aria-hidden="true">
        @for (c of copos; track $index) {
          <span class="copo"
            [style.left.%]="c.x" [style.width.px]="c.size" [style.height.px]="c.size"
            [style.animation-duration.s]="c.dur" [style.animation-delay.s]="c.delay"
            [style.opacity]="c.op"></span>
        }
      </div>

      <!-- Destellos en colores navideños -->
      <div class="nv-chispas" aria-hidden="true">
        @for (s of chispas; track $index) {
          <svg class="chispa" viewBox="0 0 24 24"
            [style.left.%]="s.x" [style.top.%]="s.y" [style.width.px]="s.size"
            [style.animation-delay.s]="s.delay" [style.color]="s.color">
            <path d="M12 0c1 7 5 11 12 12-7 1-11 5-12 12-1-7-5-11-12-12 7-1 11-5 12-12z" fill="currentColor"/>
          </svg>
        }
      </div>

      <!-- Iconos decorativos -->
      <div class="nv-iconos" aria-hidden="true">
        <svg class="ico ico-arbol" viewBox="0 -2 64 84">
          <polygon points="32,8 50,34 14,34" fill="#1f7a4d"/>
          <polygon points="32,22 56,54 8,54" fill="#18663f"/>
          <polygon points="32,36 60,72 4,72" fill="#145a37"/>
          <rect x="28" y="72" width="8" height="9" fill="#6b4226"/>
          <path d="M32 -2l2.4 5 5.4.6-4 3.7 1.1 5.4L32 10l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z" fill="#d9b25f"/>
          <circle cx="26" cy="44" r="2.6" fill="#c0262f"/><circle cx="38" cy="50" r="2.6" fill="#d9b25f"/>
          <circle cx="22" cy="62" r="2.6" fill="#d9b25f"/><circle cx="42" cy="64" r="2.6" fill="#c0262f"/>
        </svg>

        <svg class="ico ico-regalo" viewBox="0 0 64 64">
          <rect x="6" y="26" width="52" height="32" rx="4" fill="#b3202a"/>
          <rect x="4" y="18" width="56" height="12" rx="3" fill="#c9323c"/>
          <rect x="28" y="18" width="8" height="40" fill="#d9b25f"/>
          <path d="M32 18c-4-12-18-12-16-4 1 4 10 4 16 4zM32 18c4-12 18-12 16-4-1 4-10 4-16 4z" fill="none" stroke="#d9b25f" stroke-width="3.5" stroke-linejoin="round"/>
        </svg>

        <svg class="ico ico-esfera" viewBox="0 0 48 64">
          <rect x="20" y="0" width="8" height="8" rx="1.5" fill="#d9b25f"/>
          <path d="M24 8v6" stroke="#d9b25f" stroke-width="2"/>
          <circle cx="24" cy="40" r="22" fill="#b3202a"/>
          <path d="M8 38c6 4 26 4 32 0" fill="none" stroke="#d9b25f" stroke-width="2.4"/>
          <ellipse cx="16" cy="30" rx="5" ry="8" fill="#fff" opacity=".22" transform="rotate(25 16 30)"/>
        </svg>

        <svg class="ico ico-baston" viewBox="0 0 48 80">
          <path d="M14 76V26a12 12 0 0 1 24 0" fill="none" stroke="#f4f1ea" stroke-width="9" stroke-linecap="round"/>
          <path d="M14 76V26a12 12 0 0 1 24 0" fill="none" stroke="#b3202a" stroke-width="9" stroke-dasharray="6 7"/>
        </svg>

        <svg class="ico ico-acebo" viewBox="0 0 64 48">
          <path d="M32 26C24 10 6 8 4 14c4 12 20 14 28 12z" fill="#1f7a4d"/>
          <path d="M32 26c8-16 26-18 28-12-4 12-20 14-28 12z" fill="#18663f"/>
          <circle cx="28" cy="30" r="6" fill="#c0262f"/><circle cx="38" cy="30" r="6" fill="#b3202a"/><circle cx="33" cy="38" r="6" fill="#c0262f"/>
        </svg>

        <svg class="ico ico-estrella" viewBox="0 0 24 24">
          <path d="M12 1l3 7 7.5.6-5.7 5 1.8 7.4L12 17l-6.6 4 1.8-7.4-5.7-5L9 8z" fill="#d9b25f"/>
        </svg>
      </div>

      <!-- Escena central -->
      <div class="nv-escena">
        <!-- Bot Papá Noel -->
        <svg class="bot" viewBox="0 0 160 210" aria-hidden="true">
          <ellipse cx="80" cy="203" rx="40" ry="5" fill="#000" opacity=".25"/>
          <!-- cuerpo -->
          <rect x="38" y="112" width="84" height="80" rx="24" fill="#b3202a"/>
          <rect x="38" y="150" width="84" height="12" fill="#1a1a1a"/>
          <rect x="68" y="147" width="24" height="18" rx="3" fill="none" stroke="#d9b25f" stroke-width="3.5"/>
          <rect x="38" y="112" width="84" height="10" rx="5" fill="#f4f1ea"/>
          <circle cx="80" cy="176" r="3" fill="#f4f1ea"/>
          <!-- brazo izquierdo -->
          <rect x="16" y="120" width="22" height="52" rx="11" fill="#b3202a"/>
          <circle cx="27" cy="176" r="11" fill="#f4f1ea"/>
          <!-- brazo derecho (saluda) -->
          <g class="brazo">
            <rect x="122" y="120" width="22" height="52" rx="11" fill="#b3202a"/>
            <circle cx="133" cy="176" r="11" fill="#f4f1ea"/>
          </g>
          <!-- cabeza -->
          <circle cx="36" cy="74" r="7" fill="#aeb8c4"/><circle cx="124" cy="74" r="7" fill="#aeb8c4"/>
          <rect x="40" y="38" width="80" height="72" rx="24" fill="#e8ecf1"/>
          <rect x="48" y="52" width="64" height="30" rx="13" fill="#15202c"/>
          <circle class="ojo" cx="67" cy="67" r="6" fill="#ffd98a"/>
          <circle class="ojo" cx="93" cy="67" r="6" fill="#ffd98a"/>
          <!-- barba -->
          <path d="M42 84c10 16 66 16 76 0v18c-6 24-70 24-76 0z" fill="#fff"/>
          <ellipse cx="68" cy="88" rx="13" ry="7" fill="#fff" stroke="#e3e6ea" stroke-width="1.5"/>
          <ellipse cx="92" cy="88" rx="13" ry="7" fill="#fff" stroke="#e3e6ea" stroke-width="1.5"/>
          <!-- gorro -->
          <path d="M40 46C42 14 76 2 106 22c8 6 12 14 14 24z" fill="#b3202a"/>
          <rect x="34" y="40" width="92" height="16" rx="8" fill="#f4f1ea"/>
          <circle cx="108" cy="20" r="10" fill="#f4f1ea"/>
        </svg>

        <!-- Texto -->
        <div class="nv-texto">
          <p class="t-sup">El área de TI te desea una</p>
          <h1 class="t-titulo">Feliz Navidad</h1>
          <span class="t-linea" aria-hidden="true"></span>
          <p class="t-sub">y un próspero Año Nuevo</p>
        </div>

        <button type="button" class="nv-continuar" (click)="continuar()">Continuar</button>
      </div>

      <div class="nv-barra" aria-hidden="true"><span [style.animation-duration.ms]="duracion"></span></div>
    </div>
  `,
  styles: [`
    :host { position: fixed; inset: 0; z-index: 9999; display: block; }
    .nv {
      position: absolute; inset: 0; overflow: hidden;
      display: flex; align-items: center; justify-content: center;
      background: radial-gradient(ellipse at 50% 35%, #0f4a37 0%, #0a3326 55%, #06201a 100%);
      animation: nv-entrada .8s ease both;
      font-family: 'Georgia', 'Times New Roman', serif;
    }
    @keyframes nv-entrada { from { opacity: 0; } to { opacity: 1; } }

    /* Nieve */
    .nv-nieve { position: absolute; inset: 0; pointer-events: none; }
    .copo {
      position: absolute; top: -12px; border-radius: 50%;
      background: #fff; filter: blur(.4px);
      animation: nv-caida linear infinite;
    }
    @keyframes nv-caida {
      0%   { transform: translate3d(0, -5vh, 0); }
      50%  { transform: translate3d(18px, 55vh, 0); }
      100% { transform: translate3d(-12px, 108vh, 0); }
    }

    /* Destellos */
    .nv-chispas { position: absolute; inset: 0; pointer-events: none; }
    .chispa { position: absolute; opacity: 0; animation: nv-brillo 3.2s ease-in-out infinite; }
    @keyframes nv-brillo {
      0%, 100% { opacity: 0; transform: scale(.3) rotate(0deg); }
      50%      { opacity: .95; transform: scale(1) rotate(45deg); }
    }

    /* Iconos */
    .nv-iconos { position: absolute; inset: 0; pointer-events: none; }
    .ico { position: absolute; opacity: 0; animation: nv-flota 5s ease-in-out infinite, nv-aparece 1s ease .9s forwards; filter: drop-shadow(0 6px 10px rgba(0,0,0,.3)); }
    .ico-arbol   { width: 92px;  left: 7%;  bottom: 9%; }
    .ico-regalo  { width: 70px;  left: 17%; bottom: 6%; animation-delay: .6s, 1.1s; }
    .ico-esfera  { width: 46px;  right: 10%; top: 12%;  animation-delay: 1.2s, 1.3s; }
    .ico-baston  { width: 44px;  right: 18%; bottom: 10%; animation-delay: .3s, 1.5s; }
    .ico-acebo   { width: 70px;  left: 9%;  top: 10%;   animation-delay: .9s, 1.7s; }
    .ico-estrella{ width: 34px;  right: 7%; bottom: 28%; animation-delay: 1.5s, 1.9s; }
    @keyframes nv-aparece { to { opacity: 1; } }
    @keyframes nv-flota { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-8px); } }

    /* Escena */
    .nv-escena { position: relative; z-index: 2; display: flex; flex-direction: column; align-items: center; text-align: center; padding: 24px; }
    .bot { width: 150px; margin-bottom: 18px; animation: nv-flota 3.6s ease-in-out infinite, nv-sube .9s cubic-bezier(.2,.8,.2,1) .3s both; }
    @keyframes nv-sube { from { opacity: 0; transform: translateY(26px); } to { opacity: 1; } }
    .brazo { transform-origin: 133px 126px; animation: nv-saludo 1.4s ease-in-out 1.4s 4; }
    @keyframes nv-saludo { 0%,100% { transform: rotate(0); } 30% { transform: rotate(-28deg); } 65% { transform: rotate(-8deg); } }
    .ojo { animation: nv-parpadeo 4s infinite; transform-origin: center; transform-box: fill-box; }
    @keyframes nv-parpadeo { 0%,92%,100% { transform: scaleY(1); } 96% { transform: scaleY(.1); } }

    .nv-texto > * { opacity: 0; }
    .t-sup {
      margin: 0 0 8px; font-size: 13px; letter-spacing: .32em; text-transform: uppercase;
      color: #d9b25f; font-family: -apple-system, 'Segoe UI', Roboto, sans-serif; font-weight: 500;
      animation: nv-texto 1.2s ease 1.2s forwards;
    }
    .t-titulo {
      margin: 0; font-size: clamp(40px, 7vw, 72px); font-weight: 400; font-style: italic; letter-spacing: .01em;
      color: #fbf7ee; text-shadow: 0 2px 24px rgba(217,178,95,.25);
      animation: nv-texto 1.6s ease 2.1s forwards;
    }
    .t-linea {
      display: block; height: 1px; width: 0; margin: 14px auto 14px; opacity: 1 !important;
      background: linear-gradient(90deg, transparent, #d9b25f, transparent);
      animation: nv-linea 1.4s ease 3.2s forwards;
    }
    .t-sub {
      margin: 0; font-size: clamp(16px, 2.4vw, 22px); letter-spacing: .06em; color: #e9e2d0;
      animation: nv-texto 1.4s ease 3.8s forwards;
    }
    @keyframes nv-texto { from { opacity: 0; transform: translateY(10px); filter: blur(4px); } to { opacity: 1; transform: none; filter: blur(0); } }
    @keyframes nv-linea { to { width: min(280px, 60vw); } }

    .nv-continuar {
      margin-top: 30px; padding: 10px 28px; border-radius: 999px; cursor: pointer;
      background: transparent; color: #d9b25f; border: 1px solid rgba(217,178,95,.55);
      font: 500 13px/1 -apple-system, 'Segoe UI', Roboto, sans-serif; letter-spacing: .14em; text-transform: uppercase;
      opacity: 0; animation: nv-texto .8s ease 4.6s forwards; transition: background .2s, color .2s;
    }
    .nv-continuar:hover { background: #d9b25f; color: #0a3326; }

    .nv-barra { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: rgba(255,255,255,.08); }
    .nv-barra span { display: block; height: 100%; width: 100%; transform-origin: left; background: linear-gradient(90deg, #b3202a, #d9b25f); animation: nv-progreso linear forwards; }
    @keyframes nv-progreso { from { transform: scaleX(0); } to { transform: scaleX(1); } }

    @media (max-width: 640px) {
      .ico-acebo, .ico-baston, .ico-estrella { display: none; }
      .ico-arbol { width: 64px; } .ico-regalo { width: 50px; left: 22%; }
      .bot { width: 120px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .copo, .chispa, .ico, .bot, .brazo, .ojo { animation: none !important; }
      .ico { opacity: 1; }
    }
  `],
})
export class NavidadOverlayComponent implements OnInit, OnDestroy {
  @Output() terminado = new EventEmitter<void>();

  duracion = NAVIDAD_DURACION_MS;
  copos: Copo[] = [];
  chispas: Chispa[] = [];

  private timer: ReturnType<typeof setTimeout> | null = null;
  private emitido = false;

  ngOnInit(): void {
    const r = (min: number, max: number) => min + Math.random() * (max - min);

    this.copos = Array.from({ length: 55 }, () => ({
      x: r(0, 100), size: r(2, 6), dur: r(7, 14), delay: r(-12, 0), op: r(0.35, 0.9),
    }));

    const colores = ['#d9b25f', '#e04b55', '#ffffff', '#3fa66f'];
    this.chispas = Array.from({ length: 22 }, (_, i) => ({
      x: r(3, 95), y: r(4, 92), size: r(10, 22), delay: r(0, 3.2), color: colores[i % colores.length],
    }));

    this.timer = setTimeout(() => this.continuar(), NAVIDAD_DURACION_MS);
  }

  continuar(): void {
    if (this.emitido) return;
    this.emitido = true;
    if (this.timer) clearTimeout(this.timer);
    this.terminado.emit();
  }

  ngOnDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}