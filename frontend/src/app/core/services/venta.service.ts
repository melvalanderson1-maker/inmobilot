import { Injectable } from '@angular/core';
import { ApiService } from './api.service';
import { Venta, VentaCreate, DocumentoUbicacion, DocumentoUbicacionCreate, EvaluacionVenta, AutorizacionVenta,ResumenDesistimiento} from '../models';

@Injectable({ providedIn: 'root' })
export class VentaService {
  constructor(private api: ApiService) {}

  crearDesdeSeparacion(idSeparacion: number, payload: VentaCreate) {
    return this.api.post<Venta>(`/ventas/desde-separacion/${idSeparacion}`, payload);
  }

  obtener(id: number) {
    return this.api.get<Venta>(`/ventas/${id}`);
  }

  generarDocumento(id: number, firmante: 'gerente' | 'apoderado' = 'gerente') {
    return this.api.post<Venta>(`/ventas/${id}/generar-documento`, { firmante });
  }

  subirDocumentoFirmado(id: number, url: string) {
    return this.api.post<Venta>(`/ventas/${id}/documento-firmado`, { url });
  }

  subirDocumentoManual(idVenta: number, url: string) {
    return this.api.post<Venta>(`/ventas/${idVenta}/documento-manual`, { url });
  }

  registrarUbicacion(id: number, payload: DocumentoUbicacionCreate) {
    return this.api.post<DocumentoUbicacion>(`/ventas/${id}/ubicacion-documento`, payload);
  }

  subirArchivo(formData: FormData) {
    return this.api.post<{ url: string }>('/uploads/comprobante', formData);
  }

  evaluar(idSeparacion: number, payload: VentaCreate) {
    return this.api.post<EvaluacionVenta>(`/ventas/evaluar/${idSeparacion}`, payload);
  }

  solicitarAutorizacion(idSeparacion: number, payload: VentaCreate) {
    return this.api.post<AutorizacionVenta>(`/ventas/solicitar-autorizacion/${idSeparacion}`, payload);
  }

  listarAutorizaciones(idSeparacion: number) {
    return this.api.get<AutorizacionVenta[]>('/ventas/autorizaciones', { id_separacion: idSeparacion });
  }

  resolverAutorizacion(id: number, aprobar: boolean, respuesta?: string) {
    return this.api.post<AutorizacionVenta>(`/ventas/autorizaciones/${id}/resolver`, { aprobar, respuesta });
  }

  crearDesdeAutorizacion(id: number) {
    return this.api.post<Venta>(`/ventas/autorizaciones/${id}/crear-venta`, {});
  }

    evaluarDirecta(payload: VentaCreate) {
    return this.api.post<EvaluacionVenta>('/ventas/directa/evaluar', payload);
  }

  crearDirecta(payload: VentaCreate) {
    return this.api.post<Venta>('/ventas/directa', payload);
  }

  solicitarAutorizacionDirecta(payload: VentaCreate) {
    return this.api.post<AutorizacionVenta>('/ventas/directa/solicitar-autorizacion', payload);
  }

  listarAutorizacionesLote(idLote: number) {
    return this.api.get<AutorizacionVenta[]>('/ventas/autorizaciones-directas', { id_lote: idLote });
  }

  ventaDeContrato(idContrato: number) {
    return this.api.get<{ id_venta: number | null }>(`/ventas/por-contrato/${idContrato}`);
  }

  registrarContrato(id: number) {
    return this.api.post<Venta>(`/ventas/${id}/registrar-contrato`, {});
  }


  subirDocumentoLegal(idVenta: number, tipo: 'escritura' | 'titulo', url: string) {
    return this.api.post<Venta>(`/ventas/${idVenta}/documento-legal`, { tipo, url });
  }


  desistir(id: number, motivo: string, anulacionUrl?: string) {
    return this.api.post<Venta>(`/ventas/${id}/desistir`, { motivo, anulacion_url: anulacionUrl || undefined });
  }

  resumenDevoluciones(id: number) {
    return this.api.get<ResumenDesistimiento>(`/ventas/${id}/devoluciones`);
  }

  solicitarDevoluciones(id: number, motivo: string) {
    return this.api.post<ResumenDesistimiento>(`/ventas/${id}/devoluciones/solicitar`, { motivo });
  }

  cancelarDevoluciones(id: number) {
    return this.api.post<ResumenDesistimiento>(`/ventas/${id}/devoluciones/cancelar`, {});
  }

  agregarComprador(id: number, idCliente: number, rol: 'conyuge' | 'copropietario', motivo?: string) {
    return this.api.post<Venta>(`/ventas/${id}/compradores`, { id_cliente: idCliente, rol, motivo: motivo || undefined });
  }

  intercambiarLotes(idVentaA: number, idVentaB: number, motivo: string) {
    return this.api.post<{ venta_a: Venta; venta_b: Venta }>('/ventas/intercambiar-lotes', {
      id_venta_a: idVentaA,
      id_venta_b: idVentaB,
      motivo,
    });
  }

  quitarComprador(id: number, idCliente: number) {
    return this.api.delete<Venta>(`/ventas/${id}/compradores/${idCliente}`);
  }

  cambiarTitular(
    id: number,
    idClienteNuevo: number,
    motivo: string,
    titularAnterior: 'quitar' | 'copropietario' | 'conyuge'
  ) {
    return this.api.post<Venta>(`/ventas/${id}/cambiar-titular`, {
      id_cliente_nuevo: idClienteNuevo,
      motivo,
      titular_anterior: titularAnterior,
    });
  }
}