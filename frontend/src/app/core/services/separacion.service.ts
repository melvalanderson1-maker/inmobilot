import { Injectable } from '@angular/core';
import { ApiService } from './api.service';
import {
  Separacion,
  SeparacionCreate,
  SeparacionUpdate,
  ComprobanteCreate,
  DevolucionCreate,
  DevolucionResolver,
  EstadoSeparacion,
} from '../models';

@Injectable({ providedIn: 'root' })
export class SeparacionService {
  constructor(private api: ApiService) {}

  listar(idProyecto: number, estado?: EstadoSeparacion) {
    const params: Record<string, unknown> = { id_proyecto: idProyecto };
    if (estado) params['estado'] = estado;
    return this.api.get<Separacion[]>('/separaciones', params);
  }

  obtener(id: number) {
    return this.api.get<Separacion>(`/separaciones/${id}`);
  }

  crear(payload: SeparacionCreate) {
    return this.api.post<Separacion>('/separaciones', payload);
  }

  actualizar(id: number, payload: SeparacionUpdate) {
    return this.api.patch<Separacion>(`/separaciones/${id}`, payload);
  }


  
  corregirVoucher(
    id: number,
    payload: { voucher_url?: string; voucher_numero?: string; medio_pago?: string; motivo: string }
  ) {
    return this.api.post<{ ok: boolean }>(`/separaciones/${id}/corregir-voucher`, {
      voucher_url: payload.voucher_url,
      numero_operacion: payload.voucher_numero,
      metodo_pago: payload.medio_pago,
      motivo: payload.motivo,
    });
  }

  voucherModificado(id: number) {
    return this.api.get<{ por: string; fecha: string; motivo: string | null } | null>(`/separaciones/${id}/voucher-modificado`);
  }

  validar(id: number) {
    return this.api.post<Separacion>(`/separaciones/${id}/validar`, {});
  }

  rechazar(id: number, motivo: string) {
    return this.api.post<Separacion>(`/separaciones/${id}/rechazar`, { motivo });
  }

  rechazarFacturacion(id: number, motivo: string) {
    return this.api.post<Separacion>(`/separaciones/${id}/rechazar-facturacion`, { motivo });
  }

  subirComprobante(id: number, payload: ComprobanteCreate) {
    return this.api.post<Separacion>(`/separaciones/${id}/comprobante`, payload);
  }

  editarComprobante(
    idSeparacion: number,
    idComprobante: number,
    payload: { tipo?: string; numero?: string; archivo_url?: string }
  ) {
    return this.api.patch<Separacion>(`/separaciones/${idSeparacion}/comprobante/${idComprobante}`, payload);
  }

  convertir(id: number) {
    return this.api.post<Separacion>(`/separaciones/${id}/convertir`, {});
  }

  solicitarDevolucion(id: number, payload: DevolucionCreate) {
    return this.api.post<Separacion>(`/separaciones/${id}/devolucion`, payload);
  }

  resolverDevolucion(id: number, payload: DevolucionResolver) {
    return this.api.post<Separacion>(`/separaciones/${id}/devolucion/resolver`, payload);
  }

  liberar(id: number) {
    return this.api.post<Separacion>(`/separaciones/${id}/liberar`, {});
  }

  generarProforma(id: number) {
    return this.api.post<Separacion>(`/separaciones/${id}/proforma`, {});
  }

  generarContrato(id: number) {
    return this.api.post<Separacion>(`/separaciones/${id}/contrato`, {});
  }

  subirArchivo(formData: FormData) {
    return this.api.post<{ url: string }>('/uploads/comprobante', formData);
  }
}