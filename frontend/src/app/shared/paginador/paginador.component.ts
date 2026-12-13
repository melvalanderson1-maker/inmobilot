import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';

export interface Pagina<T> {
  items: T[];
  total: number;
  pagina: number;
  por_pagina: number;
}

@Component({
  selector: 'app-paginador',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (total > 0) {
      <nav class="pg" aria-label="Paginación">
        <span class="pg-info">Mostrando <b>{{ desde }}–{{ hasta }}</b> de <b>{{ total }}</b></span>
        <div class="pg-ctrl">
          <button type="button" class="pg-btn" (click)="ir(pagina - 1)" [disabled]="pagina <= 1" aria-label="Página anterior">‹</button>
          @for (p of paginas; track $index) {
            @if (p === 0) {
              <span class="pg-gap">…</span>
            } @else {
              <button type="button" class="pg-btn" [class.is-on]="p === pagina" [attr.aria-current]="p === pagina ? 'page' : null" (click)="ir(p)">{{ p }}</button>
            }
          }
          <button type="button" class="pg-btn" (click)="ir(pagina + 1)" [disabled]="pagina >= totalPaginas" aria-label="Página siguiente">›</button>
        </div>
        <label class="pg-size">
          <span>Por página</span>
          <select (change)="tamano($event)">
            @for (o of opciones; track o) {
              <option [value]="o" [selected]="o === porPagina">{{ o }}</option>
            }
          </select>
        </label>
      </nav>
    }
  `,
  styles: [`
    .pg { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; margin:16px 0 8px; font-size:.9rem; color:var(--text-3,#5f6b66); }
    .pg-ctrl { display:flex; align-items:center; gap:4px; flex-wrap:wrap; }
    .pg-btn { min-width:36px; height:36px; padding:0 10px; border:1px solid var(--border,#d5dbd8); background:#fff; border-radius:10px; cursor:pointer; font:inherit; color:inherit; }
    .pg-btn:hover:not(:disabled) { border-color:var(--brand,#0f7a5c); color:var(--brand,#0f7a5c); }
    .pg-btn.is-on { background:var(--brand,#0f7a5c); border-color:var(--brand,#0f7a5c); color:#fff; font-weight:600; }
    .pg-btn:disabled { opacity:.4; cursor:default; }
    .pg-gap { padding:0 4px; }
    .pg-size { display:flex; align-items:center; gap:8px; }
    .pg-size select { height:36px; border:1px solid var(--border,#d5dbd8); border-radius:10px; padding:0 8px; font:inherit; background:#fff; }
  `],
})
export class PaginadorComponent {
  @Input() pagina = 1;
  @Input() porPagina = 20;
  @Input() total = 0;
  @Input() opciones: number[] = [10, 20, 50, 100];
  @Output() cambiarPagina = new EventEmitter<number>();
  @Output() cambiarTamano = new EventEmitter<number>();

  get totalPaginas(): number {
    return Math.max(1, Math.ceil(this.total / this.porPagina));
  }
  get desde(): number {
    return this.total === 0 ? 0 : (this.pagina - 1) * this.porPagina + 1;
  }
  get hasta(): number {
    return Math.min(this.pagina * this.porPagina, this.total);
  }

  /** 0 = puntos suspensivos */
  get paginas(): number[] {
    const t = this.totalPaginas;
    const p = this.pagina;
    if (t <= 7) return Array.from({ length: t }, (_, i) => i + 1);
    const set = new Set([1, t, p - 1, p, p + 1].filter((n) => n >= 1 && n <= t));
    const orden = [...set].sort((a, b) => a - b);
    const salida: number[] = [];
    orden.forEach((n, i) => {
      if (i > 0 && n - orden[i - 1] > 1) salida.push(0);
      salida.push(n);
    });
    return salida;
  }

  ir(n: number): void {
    if (n < 1 || n > this.totalPaginas || n === this.pagina) return;
    this.cambiarPagina.emit(n);
  }

  tamano(e: Event): void {
    this.cambiarTamano.emit(Number((e.target as HTMLSelectElement).value));
  }
}