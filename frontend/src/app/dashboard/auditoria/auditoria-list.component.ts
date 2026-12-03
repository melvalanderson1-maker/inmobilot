import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ApiService } from '../../core/services/api.service';

interface OpcionAud { valor: string; etiqueta: string }
interface RegistroAud {
  id: number;
  fecha: string | null;
  usuario: string | null;
  entidad: string;
  id_entidad: number;
  referencia: string;
  accion: string;
  accion_texto: string;
  cambios: Record<string, any> | null;
}
interface RespuestaAud { total: number; pagina: number; por_pagina: number; items: RegistroAud[] }
interface OpcionesAud {
  usuarios: { id: number; nombre: string }[];
  entidades: OpcionAud[];
  acciones: OpcionAud[];
}
type Tono = 'ok' | 'peligro' | 'aviso' | 'info';

const NOMBRES_CAMPO: Record<string, string> = {
  comprobante_url: 'Voucher / archivo',
  monto: 'Monto',
  fecha_pago: 'Fecha de pago',
  metodo_pago: 'Método de pago',
  numero_operacion: 'N° de operación',
  observacion: 'Observación',
  motivo: 'Motivo',
  motivo_rechazo_previo: 'Motivo de rechazo previo',
  id_contrato: 'Contrato (id)',
  id_separacion: 'Separación (id)',
  id_lote: 'Lote (id)',
  importe: 'Importe',
  numero: 'Número',
  tipo: 'Tipo',
  archivo_url: 'Archivo',
  voucher_url: 'Voucher',
  voucher_numero: 'N° de operación',
  nota_credito_numero: 'N° nota de crédito',
  nota_credito_url: 'Archivo nota de crédito',
  fecha_inicio: 'Fecha de inicio',
  fecha_vencimiento: 'Fecha de vencimiento',
  concepto: 'Concepto',
  numero_contrato: 'N° de contrato',
  lote: 'Lote',
  estado: 'Estado',
  solicitado_por: 'Solicitado por',
  forma_pago: 'Forma de pago',
  precio_total: 'Precio total (S/)',
  inicial: 'Inicial (S/)',
  plazo_meses: 'Plazo (meses)',
  motivos: 'Motivos',
  respuesta: 'Respuesta de gerencia',
  id_venta: 'Venta (id)',
};

const FILTROS_VACIOS = { entidad: '', accion: '', id_usuario: '', id_entidad: '', desde: '', hasta: '' };

@Component({
  selector: 'app-auditoria-list',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './auditoria-list.component.html',
  styleUrl: './auditoria-list.component.css',
})
export class AuditoriaListComponent implements OnInit {
  opciones = signal<OpcionesAud>({ usuarios: [], entidades: [], acciones: [] });
  registros = signal<RegistroAud[]>([]);
  total = signal(0);
  pagina = signal(1);
  cargando = signal(false);
  abierto = signal<number | null>(null);
  filtrosAbiertos = signal(false);

  readonly porPagina = 50;
  readonly esqueleto = [1, 2, 3, 4, 5, 6];
  totalPaginas = computed(() => Math.max(1, Math.ceil(this.total() / this.porPagina)));

  filtros = { ...FILTROS_VACIOS };

  constructor(private api: ApiService) {}

  ngOnInit(): void {
    this.api.get<OpcionesAud>('/auditoria/opciones').subscribe((o) => this.opciones.set(o));
    this.buscar();
  }

  get filtrosActivos(): number {
    return Object.values(this.filtros).filter((v) => v !== '' && v !== null).length;
  }

  buscar(pagina = 1): void {
    this.pagina.set(pagina);
    this.cargando.set(true);
    this.abierto.set(null);
    const params: Record<string, string | number> = { pagina, por_pagina: this.porPagina };
    for (const [k, v] of Object.entries(this.filtros)) {
      if (v !== '' && v !== null) params[k] = v as string;
    }
    this.api.get<RespuestaAud>('/auditoria/buscar', params).subscribe({
      next: (r) => {
        this.registros.set(r.items);
        this.total.set(r.total);
        this.cargando.set(false);
      },
      error: () => this.cargando.set(false),
    });
  }

  aplicar(): void {
    this.filtrosAbiertos.set(false);
    this.buscar();
  }

  limpiar(): void {
    this.filtros = { ...FILTROS_VACIOS };
    this.buscar();
  }

  // ---- Atajos de fecha (hora de Lima) ----
  private hoyLima(): Date {
    const iso = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
    return new Date(iso + 'T00:00:00');
  }

  private aISO(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  rapido(dias: number): void {
    const hoy = this.hoyLima();
    const ini = new Date(hoy);
    ini.setDate(ini.getDate() - dias);
    this.filtros.desde = this.aISO(ini);
    this.filtros.hasta = this.aISO(hoy);
    this.aplicar();
  }

  alternar(id: number): void {
    this.abierto.set(this.abierto() === id ? null : id);
  }

  // ---- Presentación ----
  private aFecha(f: string): Date {
    return new Date(f.endsWith('Z') || f.includes('+') ? f : f + 'Z');
  }

  fecha(f: string | null): string {
    if (!f) return '—';
    return this.aFecha(f).toLocaleDateString('es-PE', {
      timeZone: 'America/Lima', day: '2-digit', month: 'short', year: 'numeric',
    });
  }

  hora(f: string | null): string {
    if (!f) return '';
    return this.aFecha(f).toLocaleTimeString('es-PE', {
      timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }

  iniciales(nombre: string | null): string {
    const p = (nombre ?? '').trim().split(' ').filter(Boolean);
    if (p.length === 0) return '?';
    if (p.length === 1) return p[0].charAt(0).toUpperCase();
    return (p[0].charAt(0) + p[1].charAt(0)).toUpperCase();
  }

  tono(accion: string): Tono {
    if (/rechaz|revert|eliminar|desist|cancelar/.test(accion)) return 'peligro';
    if (/editar|corregir|recalcular/.test(accion)) return 'aviso';
    if (/validar|facturar|crear|registrar|emitir|convertir|finalizar|ejecutar|liberar|aprobar|usar_autorizacion/.test(accion)) return 'ok';
    return 'info';
  }

  esUrl(t: string): boolean {
    return t.startsWith('http://') || t.startsWith('https://');
  }

  private fmt(v: any): string {
    if (v === null || v === undefined || v === '') return '—';
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.join(' · ') || '—';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }

  detalle(c: Record<string, any> | null) {
    if (!c) return [];
    return Object.entries(c).map(([campo, v]) => {
      const esCambio = v && typeof v === 'object' && 'antes' in v && 'despues' in v;
      return {
        campo: NOMBRES_CAMPO[campo] ?? campo.replace(/_/g, ' '),
        cambio: !!esCambio,
        antes: esCambio ? this.fmt(v.antes) : '',
        despues: esCambio ? this.fmt(v.despues) : this.fmt(v),
      };
    });
  }
}