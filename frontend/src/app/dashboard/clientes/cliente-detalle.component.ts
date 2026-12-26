import { CommonModule } from '@angular/common';
import { Component, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { ClienteService } from '../../core/services/cliente.service';
import { ToastService } from '../../core/services/toast.service';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ClienteDetalle, ClienteUpdate } from '../../core/models';

@Component({
  selector: 'app-cliente-detalle',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './cliente-detalle.component.html',
  styleUrl: './cliente-detalle.component.css',
})
export class ClienteDetalleComponent implements OnInit {
  cliente = signal<ClienteDetalle | null>(null);
  cargando = signal(false);
  idCliente!: number;

  registrandoConyuge = signal(false);

  /** true = se pueden cambiar los DNI desde el detalle. Poner en false al terminar la carga de datos. */
  /** Solo el dueño del cliente (o admin/gerencia) puede subir o cambiar archivos */
  get permitirEditarArchivos(): boolean {
    return this.cliente()?.es_editable !== false;
  }
  reemplazandoDni = signal<string | null>(null);

  // ---- Reasignar cliente (solo admin y gerencia) ----
  mostrarReasignar = signal(false);
  procesandoReasignar = signal(false);
  ejecutivos = signal<{ id: number; nombre: string }[]>([]);
  idNuevoEjecutivo: number | null = null;
  motivoReasignar = '';

  constructor(
    private clienteService: ClienteService,
    private toastService: ToastService,
    private route: ActivatedRoute,
    private router: Router,
    private api: ApiService,
    private auth: AuthService
  ) {}

  get puedeReasignar(): boolean {
    return this.auth.puede('reasignar_cliente');
  }

  abrirReasignar(): void {
    this.idNuevoEjecutivo = null;
    this.motivoReasignar = '';
    this.mostrarReasignar.set(true);
    this.api.get<{ id: number; nombre: string }[]>('/clientes/asignables').subscribe({
      next: (l) => this.ejecutivos.set(l),
      error: (err) => this.toastService.error(err?.error?.detail ?? 'No se pudo cargar la lista de ejecutivos'),
    });
  }

  confirmarReasignar(): void {
    const motivo = this.motivoReasignar.trim();
    if (!this.idNuevoEjecutivo) {
      this.toastService.error('Selecciona al ejecutivo');
      return;
    }
    if (motivo.length < 5) {
      this.toastService.error('Indica el motivo (mínimo 5 caracteres)');
      return;
    }
    this.procesandoReasignar.set(true);
    this.api
      .post<unknown>(`/clientes/${this.idCliente}/reasignar`, { id_usuario: this.idNuevoEjecutivo, motivo })
      .subscribe({
        next: () => {
          this.procesandoReasignar.set(false);
          this.mostrarReasignar.set(false);
          this.toastService.exito('Cliente reasignado. Quedó registrado en auditoría.');
          this.cargar();
        },
        error: (err) => {
          this.procesandoReasignar.set(false);
          this.toastService.error(err?.error?.detail ?? 'No se pudo reasignar el cliente');
        },
      });
  }

  ngOnInit(): void {
    // Suscripción al parámetro: al pasar de un cliente a otro la pantalla se recarga
    this.route.paramMap.subscribe((p) => {
      this.idCliente = Number(p.get('id'));
      this.cargar();
    });
  }


  onReemplazarDni(event: Event, destino: 'titular_frente' | 'titular_reverso' | 'conyuge_frente' | 'conyuge_reverso'): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    input.value = '';
    if (!archivo) return;

    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(archivo.type)) {
      this.toastService.error('Formato no permitido (usa JPG, PNG o PDF)');
      return;
    }
    if (archivo.size > 8 * 1024 * 1024) {
      this.toastService.error('El archivo debe pesar menos de 8MB');
      return;
    }

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.reemplazandoDni.set(destino);

    this.clienteService.subirArchivo(formData).subscribe({
      next: (res) => {
        const c = this.cliente();
        let payload: Record<string, unknown>;

        if (destino === 'titular_frente') payload = { dni_frente_url: res.url };
        else if (destino === 'titular_reverso') payload = { dni_reverso_url: res.url };
        else {
          const cy = c?.conyuge;
          if (!cy) {
            this.reemplazandoDni.set(null);
            return;
          }
          // El backend reemplaza el cónyuge completo: se envían todos sus datos
          payload = {
            conyuge: {
              nombres: cy.nombres,
              apellidos: cy.apellidos,
              numero_documento: cy.numero_documento,
              telefono: cy.telefono ?? null,
              direccion: (cy as unknown as { direccion?: string | null }).direccion ?? null,
              dni_frente_url: destino === 'conyuge_frente' ? res.url : cy.dni_frente_url ?? null,
              dni_reverso_url: destino === 'conyuge_reverso' ? res.url : cy.dni_reverso_url ?? null,
            },
          };
        }

        this.clienteService.actualizar(this.idCliente, payload as unknown as ClienteUpdate).subscribe({
          next: () => {
            this.reemplazandoDni.set(null);
            this.toastService.exito('Archivo actualizado');
            this.cargar();
          },
          error: (err) => {
            this.reemplazandoDni.set(null);
            this.toastService.error(err?.error?.detail ?? 'No se pudo guardar el archivo');
          },
        });
      },
      error: (err) => {
        this.reemplazandoDni.set(null);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el archivo');
      },
    });
  }


  registrarConyugeComoCliente(): void {
    this.registrandoConyuge.set(true);
    this.clienteService.conyugeComoCliente(this.idCliente).subscribe({
      next: (c) => {
        this.registrandoConyuge.set(false);
        this.toastService.exito('Cónyuge registrada como cliente');
        this.router.navigate(['/dashboard/clientes', c.id]);
      },
      error: (err) => {
        this.registrandoConyuge.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo registrar al cónyuge como cliente');
      },
    });
  }

  cargar(): void {
    this.cargando.set(true);
    this.clienteService.obtener(this.idCliente).subscribe({
      next: (res) => {
        this.cliente.set(res);
        this.cargando.set(false);
      },
      error: () => this.cargando.set(false),
    });
  }

  volver(): void {
    this.router.navigate(['/dashboard/clientes']);
  }

  editar(): void {
    this.router.navigate(['/dashboard/clientes', this.idCliente, 'editar']);
  }

  irASeparacion(idSeparacion: number): void {
    this.router.navigate(['/dashboard/separaciones', idSeparacion]);
  }

  nombreCompleto(): string {
    const c = this.cliente();
    if (!c) return '';
    return c.tipo_persona === 'juridica' ? c.razon_social || c.nombres : `${c.nombres} ${c.apellidos}`;
  }

  etiquetaEstadoSep(estado: string): string {
    const mapa: Record<string, string> = {
      pendiente_caja: 'Pendiente Caja',
      pendiente_facturacion: 'Pendiente Facturación',
      vigente: 'Vigente',
      vencida: 'Vencida',
      convertida: 'Convertida',
      devolucion_pendiente: 'Devolución pendiente',
      devuelta: 'Devuelta',
      rechazada: 'Rechazada',
    };
    return mapa[estado] ?? estado;
  }
}


