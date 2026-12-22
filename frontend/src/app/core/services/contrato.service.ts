import { Injectable } from '@angular/core';
import { ApiService } from './api.service';
import { Contrato, ContratoCreate, CronogramaCuota, PagoCreate, Pago, CotizacionAmortizacion, CotizacionCancelacion } from '../models';

export interface RegenerarCronogramaResultado {
  guardado: boolean;
  credito_aplicado: string;
  frecuencia_cuota: string;
  plazo_meses: number;
  numero_cuotas: number;
  tea: string;
  interes_total: string;
  monto_financiar: string;
  cuotas: {
    numero_pago: number;
    fecha: string;
    monto_cuota: string;
    amortizacion: string;
    interes: string;
    monto_pagado: string;
    estado: string;
  }[];
}

@Injectable({ providedIn: 'root' })
export class ContratoService {
  constructor(private api: ApiService) {}

  listar(idProyecto: number) {
    return this.api.get<Contrato[]>('/contratos', { id_proyecto: idProyecto });
  }

  crear(payload: ContratoCreate) {
    return this.api.post<Contrato>('/contratos', payload);
  }

  regenerarCronograma(idContrato: number, payload: unknown) {
    return this.api.post<RegenerarCronogramaResultado>(`/contratos/${idContrato}/regenerar-cronograma`, payload);
  }

  cronograma(idContrato: number) {
    return this.api.get<CronogramaCuota[]>(`/contratos/${idContrato}/cronograma`);
  }

  registrarPago(idContrato: number, payload: PagoCreate) {
    return this.api.post<Pago>(`/contratos/${idContrato}/pagos`, payload);
  }

  subirComprobante(formData: FormData) {
    return this.api.post<{ url: string }>('/uploads/comprobante', formData);
  }

  listarPagos(idContrato: number) {
    return this.api.get<Pago[]>(`/contratos/${idContrato}/pagos`);
  }

  cotizarAmortizacion(
    idContrato: number,
    params: { monto: number; fecha_pago: string; modalidad: 'amortizar_cuota' | 'amortizar_plazo' }
  ) {
    return this.api.get<CotizacionAmortizacion>(`/contratos/${idContrato}/cotizar-amortizacion`, params);
  }

  cotizarCancelacion(idContrato: number, params: { fecha_pago: string }) {
    return this.api.get<CotizacionCancelacion>(`/contratos/${idContrato}/cotizar-cancelacion`, params);
  }
}