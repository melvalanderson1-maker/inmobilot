import { Injectable } from '@angular/core';
import { ApiService } from './api.service';
import { Pago, PagoCola, PagoComprobanteIn } from '../models';
import { Pagina } from '../../shared/paginador/paginador.component';

export interface RespuestaPagos extends Pagina<PagoCola> {
  conteo: Record<string, number>;
}

@Injectable({ providedIn: 'root' })
export class PagoService {
  constructor(private api: ApiService) {}

  listar(idProyecto: number) {
    return this.api.get<PagoCola[]>('/pagos', { id_proyecto: idProyecto });
  }

  paginado(params: Record<string, string | number>) {
    return this.api.get<RespuestaPagos>('/pagos/paginado', params);
  }

  validar(id: number) {
    return this.api.post<Pago>(`/pagos/${id}/validar`, {});
  }

  rechazar(id: number, motivo: string) {
    return this.api.post<Pago>(`/pagos/${id}/rechazar`, { motivo });
  }

  rechazarFacturacion(id: number, motivo: string) {
    return this.api.post<Pago>(`/pagos/${id}/rechazar-facturacion`, { motivo });
  }

  subirComprobante(id: number, payload: PagoComprobanteIn) {
    return this.api.post<Pago>(`/pagos/${id}/comprobante`, payload);
  }

  actualizar(
    id: number,
    payload: {
      monto?: number;
      fecha_pago?: string;
      metodo_pago?: string;
      numero_operacion?: string | null;
      comprobante_url?: string;
      observacion?: string | null;
    }
  ) {
    return this.api.patch<Pago>(`/pagos/${id}`, payload);
  }


  
  rehacer(
    id: number,
    payload: { motivo: string; monto?: number; fecha_pago?: string; metodo_pago?: string; numero_operacion?: string; voucher_url?: string }
  ) {
    return this.api.post<Pago>(`/pagos/${id}/rehacer`, payload);
  }

  corregirVoucher(
    id: number,
    payload: { voucher_url?: string; numero_operacion?: string; metodo_pago?: string; motivo: string }
  ) {
    return this.api.post<Pago>(`/pagos/${id}/corregir-voucher`, payload);
  }
  subirArchivo(formData: FormData) {
    return this.api.post<{ url: string }>('/uploads/comprobante', formData);
  }
}