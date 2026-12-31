import { Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, inject, signal } from '@angular/core';
import { Subscription } from 'rxjs';

import { ClienteService } from '../../core/services/cliente.service';
import { ToastService } from '../../core/services/toast.service';
import { Cliente } from '../../core/models';

@Component({
  selector: 'app-conyuge-sugerido',
  standalone: true,
  template: `
    @if (conyuge(); as cy) {
      @if (!excluidos.includes(cy.numero_documento)) {
        <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:10px 12px;margin:8px 0;border:1px dashed currentColor;border-radius:10px">
          <span>
            <strong>{{ titular() }}</strong> tiene cónyuge:
            <strong>{{ cy.nombres }} {{ cy.apellidos }}</strong> · {{ cy.numero_documento }}
            @if (soloAviso) { <br /><small>Podrás agregarlo como comprador al iniciar la venta.</small> }
          </span>
          @if (!soloAviso) {
            <button type="button" (click)="seleccionar()" [disabled]="cargando()"
                    style="padding:6px 14px;border:1px solid currentColor;border-radius:8px;background:transparent;color:inherit;cursor:pointer">
              {{ cargando() ? 'Agregando...' : '+ Agregar como comprador' }}
            </button>
          }
        </div>
      }
    }
  `,
})
export class ConyugeSugeridoComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) idCliente!: number;
  /** Documentos que ya figuran como compradores */
  @Input() excluidos: string[] = [];
  @Input() soloAviso = false;
  @Output() agregar = new EventEmitter<Cliente>();

  private readonly clienteService = inject(ClienteService);
  private readonly toast = inject(ToastService);
  private sub?: Subscription;

  conyuge = signal<{ nombres: string; apellidos: string; numero_documento: string } | null>(null);
  titular = signal('');
  cargando = signal(false);

  ngOnChanges(cambios: SimpleChanges): void {
    if (!cambios['idCliente']) return;
    this.sub?.unsubscribe();
    this.conyuge.set(null);
    if (!this.idCliente) return;
    this.sub = this.clienteService.obtener(this.idCliente).subscribe({
      next: (c) => {
        this.titular.set(c.tipo_persona === 'juridica' ? c.razon_social || c.nombres : `${c.nombres} ${c.apellidos}`);
        // Convertir al cónyuge en cliente exige ser dueño del cliente (el backend responde 403 si no).
        // En modo "solo aviso" no se llama al backend, así que siempre se muestra.
        this.conyuge.set(this.soloAviso || c.es_editable !== false ? (c.conyuge ?? null) : null);
      },
      error: () => this.conyuge.set(null),
    });
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  seleccionar(): void {
    this.cargando.set(true);
    this.clienteService.conyugeComoCliente(this.idCliente).subscribe({
      next: (c) => {
        this.cargando.set(false);
        this.agregar.emit(c);
      },
      error: (err) => {
        this.cargando.set(false);
        this.toast.error(err?.error?.detail ?? 'No se pudo agregar al cónyuge');
      },
    });
  }
}