export interface Rol {
  id: number;
  clave: string;
  nombre: string;
}

export interface Modulo {
  id: number;
  clave: string;
  nombre: string;
  ruta: string;
}

export interface UsuarioMe {
  id: number;
  nombre: string;
  correo: string;
  telefono?: string;
  rol: Rol;
  id_empresa?: number;
  modulos: Modulo[];
  acciones?: string[];
  proyectos: number[];
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  usuario: UsuarioMe;
}

export type EstadoLote = 'libre' | 'vendido' | 'bloqueado' | 'separado';

export interface LoteImagen {
  id: number;
  url: string;
  orden: number;
  es_portada: boolean;
}

export interface ServiciosLote {
  agua?: boolean;
  desague?: boolean;
  luz?: boolean;
  internet?: boolean;
}

export interface Lote {
  id: number;
  id_proyecto: number;
  id_manzana: number;
  codigo: string;
  ubicacion_lote?: string;
  perimetro?: number;
  area_m2: number;
  precio_m2_base?: number;
  precio_total_base?: number;
  precio_m2_contado?: number;
  precio_total_contado?: number;
  precio_m2_financiado?: number;
  inicial_financiado?: number;
  monto_financiado?: number;
  precio_total_financiado?: number;
  inicial_financiado_60c?: number;
  cuota_mensual_60c?: number;
  frontis?: string;
  frente_colindante?: string;
  frente_medida?: number;
  derecha_colindante?: string;
  derecha_medida?: number;
  izquierda_colindante?: string;
  izquierda_medida?: number;
  fondo_colindante?: string;
  fondo_medida?: number;
  estado: EstadoLote;
  partida_registral?: string;
  sunarp_url?: string | null;
  activo: boolean;
  imagenes: LoteImagen[];
  mapa_x?: number;
  mapa_y?: number;
  creado_por_nombre?: string;
  actualizado_por_nombre?: string;
  servicios?: ServiciosLote;
}

export interface LotePublico {
  id: number;
  codigo: string;
  ubicacion_lote?: string;
  perimetro?: number;
  frontis?: string;
  area_m2: number;
  precio_total_base?: number;
  precio_total_contado?: number;
  precio_total_financiado?: number;
  url: string;
  estado: EstadoLote;
  imagenes: LoteImagen[];
  sunarp_url?: string;
  servicios?: ServiciosLote;
  mapa_x?: number;
  mapa_y?: number;
}

export interface Proyecto {
  id: number;
  id_empresa: number;
  nombre: string;
  slug: string;
  departamento?: string;
  provincia?: string;
  distrito?: string;
  descripcion?: string;
  logo_url?: string;
  moneda: string;
  activo: boolean;
}

export interface ProyectoCreate {
  nombre: string;
  slug: string;
  departamento?: string;
  provincia?: string;
  distrito?: string;
  descripcion?: string;
  logo_url?: string;
  moneda?: string;
}

export interface Etapa {
  id: number;
  id_proyecto: number;
  nombre: string;
  partida_registral: string;
  sunarp_url?: string;
  orden: number;
}

export interface EtapaCreate {
  id_proyecto: number;
  nombre: string;
  partida_registral: string;
  sunarp_url?: string;
  orden?: number;
}

export interface EtapaUpdate {
  nombre?: string;
  partida_registral?: string;
  sunarp_url?: string;
  orden?: number;
}

export interface Manzana {
  id: number;
  id_proyecto: number;
  id_etapa: number;
  nombre: string;
  etapa?: Etapa;
}

export interface ManzanaCreate {
  id_proyecto: number;
  id_etapa: number;
  nombre: string;
}

export type EstadoLead = 'nuevo' | 'contactado' | 'en_seguimiento' | 'convertido' | 'descartado';
export type OrigenLead = 'web' | 'whatsapp' | 'facebook' | 'instagram' | 'referido' | 'otro';

export interface Lead {
  id: number;
  id_proyecto: number;
  id_lote?: number;
  nombre?: string;
  telefono?: string;
  correo?: string;
  mensaje?: string;
  origen: OrigenLead;
  estado: EstadoLead;
  id_ejecutivo_asignado?: number;
  created_at: string;
}

export interface LeadSeguimiento {
  id: number;
  id_lead: number;
  id_usuario?: number;
  nota?: string;
  created_at: string;
}

export interface Notificacion {
  id: number;
  tipo: string;
  titulo: string;
  mensaje?: string;
  data?: Record<string, unknown>;
  leido: boolean;
  created_at: string;
}



export interface Rol {
  id: number;
  clave: string;
  nombre: string;
}

export interface Usuario {
  id: number;
  nombre: string;
  tiene_firma?: boolean;
  correo: string;
  telefono?: string;
  id_rol: number;
  rol: Rol;
  id_empresa?: number;
  activo: boolean;
  created_at: string;
  proyectos: number[];
}

export interface UsuarioCreate {
  nombre: string;
  correo: string;
  password: string;
  telefono?: string;
  id_rol: number;
  proyectos: number[];
}

export interface UsuarioUpdate {
  nombre?: string;
  correo?: string;
  password?: string;
  telefono?: string;
  id_rol?: number;
  activo?: boolean;
  proyectos?: number[];
}



export type FormaPago = 'contado' | 'credito';
export type EstadoContrato = 'vigente' | 'cancelado' | 'moroso' | 'anulado';
export type EstadoCuota = 'pendiente' | 'pagada' | 'vencida' | 'parcial';
export type RolClienteContrato = 'titular' | 'conyuge' | 'copropietario';

export type TipoPersona = 'natural' | 'juridica';
export type EstadoCivil = 'soltero' | 'casado' | 'viudo' | 'divorciado';

export interface ClienteConyugeIn {
  nombres: string;
  apellidos: string;
  numero_documento: string;
  telefono?: string;
  direccion?: string;
  dni_frente_url?: string;
  dni_reverso_url?: string;
}

export interface ClienteConyugeOut {
  id: number;
  nombres: string;
  apellidos: string;
  numero_documento: string;
  telefono?: string;
  direccion?: string;
  dni_frente_url?: string;
  dni_reverso_url?: string;
}

export interface ClienteCreate {
  tipo_persona?: TipoPersona;
  tipo_documento: string;
  numero_documento: string;
  nombres: string;
  apellidos: string;
  correo?: string;
  telefono?: string;
  direccion?: string;
  dni_frente_url?: string;
  dni_reverso_url?: string;
  fecha_nacimiento?: string;
  estado_civil?: EstadoCivil;
  sexo?: 'M' | 'F';
  segundo_contacto_nombre?: string;
  segundo_contacto_telefono?: string;
  ruc?: string;
  razon_social?: string;
  representante_legal?: string;
  representante_tipo_documento?: string;
  representante_numero_documento?: string;
  conyuge?: ClienteConyugeIn;
}

export interface ClienteUpdate {
  tipo_documento?: string;
  numero_documento?: string;
  nombres?: string;
  apellidos?: string;
  correo?: string | null;
  telefono?: string;
  direccion?: string;
  dni_frente_url?: string;
  dni_reverso_url?: string;
  fecha_nacimiento?: string | null;
  estado_civil?: EstadoCivil | null;
  sexo?: 'M' | 'F' | null;
  segundo_contacto_nombre?: string | null;
  segundo_contacto_telefono?: string | null;
  ruc?: string | null;
  razon_social?: string | null;
  representante_legal?: string | null;
  representante_tipo_documento?: string | null;
  representante_numero_documento?: string | null;
  activo?: boolean;
  conyuge?: ClienteConyugeIn;
}

export interface ContratoClienteIn {
  id_cliente?: number;
  cliente_nuevo?: ClienteCreate;
  rol: RolClienteContrato;
}

export interface ContratoCreate {
  numero_contrato: string;
  id_lote: number;
  fecha_contrato: string;
  precio_total: number;
  inicial_abonado: number;
  fecha_abono?: string;
  tiene_interes: boolean;
  forma_pago: FormaPago;
  frecuencia_cuota: string;
  saldo_financiado: number;
  numero_cuotas: number;
  tea?: number;
  tcea?: number;
  tem?: number;
  fecha_inicio_interes?: string;
  tipo_contrato?: string;
  observaciones?: string;
  clientes: ContratoClienteIn[];
}

export interface ContratoLote {
  id: number;
  codigo: string;
  ubicacion_lote?: string;
}

export interface ContratoClienteInfo {
  nombre?: string;
  tipo_persona?: string;
  representante_legal?: string | null;
  id_cliente: number;
  nombres: string;
  apellidos: string;
  numero_documento: string;
  rol: RolClienteContrato;
}

export interface Contrato {
  id: number;
  numero_contrato: string;
  id_lote: number;
  id_proyecto: number;
  fecha_contrato: string;
  precio_total: number;
  inicial_abonado: number;
  forma_pago: FormaPago;
  frecuencia_cuota: string;
  saldo_financiado: number;
  numero_cuotas: number;
  tiene_interes?: boolean;
  tea?: number | string | null;
  tipo_contrato?: string;
  observaciones?: string;
  estado: EstadoContrato;
  lote?: ContratoLote;
  clientes: ContratoClienteInfo[];
  id_venta?: number | null;
  fase_documental?: string | null;   // = estado de la venta
  ubicacion_actual?: string | null;  // ubicación del documento en curso
  tramite_actual?: string | null;    // pendiente | en_proceso | concretado
  id_ejecutivo?: number | null;      // usuario que registró el contrato
  ejecutivo_nombre?: string | null;
  separacion_ejecutivo_nombre?: string | null;
}


export interface CronogramaCuota {
  id: number;
  numero_cuota: number;
  fecha_pago_programada: string;
  capital?: number;
  amortizacion?: number;
  interes_mensual?: number;
  interes_acumulado?: number;
  monto_cuota: number;
  requiere_pago: boolean;
  estado: EstadoCuota;
  monto_pagado: number; 
  fecha_pago_real?: string;
  numero_pago?: number;
}


export interface PagoCreate {
  abono_libre?: boolean;
  id_cuota?: number;
  cantidad_cuotas?: number;
  monto: number;
  fecha_pago: string;
  metodo_pago?: string;
  numero_operacion?: string;
  comprobante_url: string;
  observacion?: string;
  modalidad?: 'adelanto' | 'amortizar_cuota' | 'amortizar_plazo' | 'cancelar';
}


export interface Pago {
  id: number;
  id_cuota?: number;
  id_contrato: number;
  monto: number;
  fecha_pago: string;
  metodo_pago?: string;
  numero_operacion?: string;
  comprobante_url?: string;
  estado: string;
  motivo_rechazo?: string;
  factura_tipo?: string;
  factura_numero?: string;
  factura_url?: string;
  observacion?: string | null;
  tipo?: string;
  cuota_desde?: number | null;
  cuota_hasta?: number | null;
  modalidad?: string;
  detalle_amortizacion?: any | null;
  documentos_fact?: { tipo?: string | null; numero: string; archivo_url?: string | null }[] | null;
}


// --------------------------------------------------------- SEPARACIONES --

export type EstadoSeparacion =
  | 'pendiente_caja'
  | 'pendiente_facturacion'
  | 'vigente'
  | 'vencida'
  | 'convertida'
  | 'devolucion_pendiente'
  | 'devuelta'
  | 'rechazada'
  | 'anulada';

export interface Cliente {
  id_usuario_registro?: number | null;
  creado_por_nombre?: string | null;
  situacion?: string | null;
  id: number;
  tipo_persona: TipoPersona;
  tipo_documento: string;
  numero_documento: string;
  nombres: string;
  apellidos: string;
  correo?: string;
  telefono?: string;
  direccion?: string;
  dni_frente_url?: string;
  dni_reverso_url?: string;
  fecha_nacimiento?: string;
  estado_civil?: EstadoCivil;
  sexo?: 'M' | 'F' | null;
  segundo_contacto_nombre?: string;
  segundo_contacto_telefono?: string;
  ruc?: string;
  razon_social?: string;
  representante_legal?: string;
  representante_tipo_documento?: string;
  representante_numero_documento?: string;
  activo: boolean;
  created_at: string;
  conyuge?: ClienteConyugeOut;
}

export interface ClienteHistorialSeparacion {
  id: number;
  id_proyecto: number;
  estado: EstadoSeparacion;
  importe: number;
  created_at: string;
  lote_codigo?: string;
}

export interface ClienteDetalle extends Cliente {
  separaciones: ClienteHistorialSeparacion[];
  es_editable?: boolean;
}

export interface ComprobanteCreate {
  tipo: string;
  numero: string;
  archivo_url: string;
}

export interface Comprobante {
  id: number;
  tipo: string;
  numero: string;
  archivo_url: string;
  created_at: string;
}

export interface DevolucionCreate {
  monto: number;
  sustento: string;
  continua_venta?: boolean;
}

export interface DevolucionResolver {
  aprobar: boolean;
  respuesta?: string;
}

export interface Devolucion {
  id: number;
  monto: number;
  sustento: string;
  estado: string;
  fecha_solicitud?: string;
  fecha_resolucion?: string;
  respuesta?: string;
  continua_venta?: boolean;
  metodo_pago?: string;
  numero_operacion?: string;
  voucher_url?: string;
  fecha_ejecucion?: string;
  nota_credito_numero?: string;
  nota_credito_url?: string;
  fecha_nota_credito?: string;
}

export interface SeparacionCreate {
  id_lote: number;
  id_cliente: number;
  fecha_inicio: string;
  fecha_vencimiento: string;
  importe: number;
  motivo?: string;
  tipo_pago?: FormaPago;
  notas?: string;
  dni_frente_url: string;
  dni_reverso_url?: string;
  voucher_url: string;
  voucher_numero: string;
  medio_pago: string;
  proforma_url?: string;
  agenda_fecha?: string;
  precio_valido_hasta: string;
  precio_descontado?: number;
  id_proforma?: number;
}

export interface SeparacionUpdate {
  id_cliente?: number;
  id_lote?: number;
  fecha_inicio?: string;
  fecha_vencimiento?: string;
  importe?: number;
  motivo?: string;
  tipo_pago?: FormaPago | null;
  notas?: string;
  agenda_fecha?: string;
  dni_frente_url?: string;
  dni_reverso_url?: string;
  voucher_url?: string;
  voucher_numero?: string;
  medio_pago?: string;
  proforma_url?: string;
  contrato_url?: string;
  contrato_firmado_url?: string;
  precio_valido_hasta?: string;
  precio_descontado?: number;
}

export interface SeparacionClienteInfo {
  tipo_persona?: string;
  razon_social?: string | null;
  ruc?: string | null;
  representante_legal?: string | null;
  id: number;
  numero_documento: string;
  nombres: string;
  apellidos: string;
  telefono?: string;
}

export interface SeparacionLoteInfo {
  id: number;
  codigo: string;
  ubicacion_lote?: string;
  manzana_nombre?: string;
  perimetro?: number;
  frontis?: string;
  sunarp_url?: string;
  area_m2: number;
  partida_registral?: string;
  precio_total_base?: number;
  precio_total_contado?: number;
  precio_total_financiado?: number;
  estado: EstadoLote;
}
export interface Separacion {
  id: number;
  id_proyecto: number;
  id_lote: number;
  id_cliente: number;
  id_ejecutivo: number;
  fecha_inicio: string;
  fecha_vencimiento: string;
  importe: number;
  motivo?: string;
  tipo_pago?: FormaPago;
  notas?: string;
  dni_frente_url: string;
  dni_reverso_url?: string;
  voucher_url: string;
  voucher_numero?: string;
  medio_pago?: string;
  precio_valido_hasta?: string;
  precio_descontado?: number | string;
  proforma_url?: string;
  contrato_url?: string;
  contrato_firmado_url?: string;
  estado: EstadoSeparacion;
  motivo_rechazo?: string;
  agenda_fecha?: string;
  fecha_conversion?: string;
  created_at: string;
  cliente?: SeparacionClienteInfo;
  lote?: SeparacionLoteInfo;
  ejecutivo_nombre?: string;
  validado_por_nombre?: string;
  comprobantes: Comprobante[];
  devoluciones: Devolucion[];
}


// ------------------------------------------------------------------ VENTAS

export type EstadoVenta =
  | 'iniciada'
  | 'documento_generado'
  | 'documento_firmado'
  | 'escriturada'
  | 'finalizada'
  | 'cancelada'
  | 'anulada';

export interface VentaClienteIn {
  id_cliente?: number;
  cliente_nuevo?: ClienteCreate;
  rol: RolClienteContrato;
}

export interface VentaCreate {
  id_separacion?: number;
  id_lote?: number;
  forma_pago: FormaPago;
  precio_total: number;
  clientes: VentaClienteIn[];
  pagos_previos?: PagoPrevio[];
  datos_credito?: DatosCredito;
  fecha_limite_saldo?: string;
}

export interface VentaClienteInfo {
  nombre?: string;
  tipo_persona?: string;
  representante_legal?: string | null;
  id_cliente: number;
  nombres: string;
  apellidos: string;
  numero_documento: string;
  rol: RolClienteContrato;
}

export interface VentaLoteInfo {
  id: number;
  codigo: string;
  manzana_nombre?: string;
  area_m2: number;
  perimetro?: number;
  frontis?: string;
  partida_registral?: string;
  sunarp_url?: string;
}

export interface DocumentoUbicacionCreate {
  tipo_documento: string;
  ubicacion: string;
  notaria_nombre?: string;
  estado_tramite?: string;
  numero_tramite?: string;
  numero_titulo?: string;
  fecha_ingreso?: string;
  observaciones?: string;
}

export interface DocumentoUbicacion {
  id: number;
  tipo_documento: string;
  ubicacion: string;
  notaria_nombre?: string;
  estado_tramite: string;
  numero_tramite?: string;
  numero_titulo?: string;
  fecha_ingreso?: string;
  fecha_actualizacion?: string;
  observaciones?: string;
  created_at: string;
}

export interface Venta {
  id: number;
  id_proyecto: number;
  id_lote: number;
  id_separacion?: number;
  id_contrato?: number;
  forma_pago: FormaPago;
  precio_total: number;
  estado: EstadoVenta;
  documento_generado_url?: string;
  documento_firmado_url?: string;
  escritura_url?: string;
  titulo_url?: string;
  anulacion_url?: string | null;
  created_at: string;
  lote?: VentaLoteInfo;
  clientes: VentaClienteInfo[];
  ubicaciones: DocumentoUbicacion[];
  pagos_previos?: { monto: number; fecha: string }[];
  datos_credito?: any;
  fecha_limite_saldo?: string | null;
  motivo_desistimiento?: string | null;
  fecha_desistimiento?: string | null;
}

// -------------------------------------------------- CONFIGURACIÓN LEGAL --

export interface EmpresaConfig {
  ruc?: string;
  representante_legal_nombre?: string;
  representante_legal_dni?: string;
  representante_legal_estado_civil?: string;
  partida_poderes?: string;
  representante_legal_genero?: string;
  representante_legal_domicilio?: string;
  representante_legal_ocupacion?: string;
  apoderado_nombre?: string;
  apoderado_dni?: string;
  apoderado_genero?: string;
  apoderado_estado_civil?: string;
  apoderado_ocupacion?: string;
  apoderado_domicilio?: string;
  apoderado_partida_poderes?: string;
  oficina_registral?: string;
  domicilio_fiscal?: string;
  cuenta_bancaria?: string;
  banco?: string;
  ciudad_firma_contratos?: string;
}

export interface PagoPrevio {
  monto: number;
  fecha: string;
  numero_operacion?: string;
  voucher_url?: string;
}

export interface DatosCredito {
  inicial_monto: number;
  fecha_deposito: string;
  numero_operacion: string;
  plazo_meses: number;
  frecuencia_cuota: string;
  tasa_interes: number;
  tea_financiamiento?: number;
  observaciones?: string;
  voucher_url?: string;
  cuotas_personalizadas?: { fecha: string; monto?: number | null }[];
}


// --------------------------------------------------------------- COBRANZA --

export interface CobranzaFila {
  periodo_monto?: number | null;
  periodo_cuotas?: number;
  cancela_en_periodo?: boolean;
  falta_cerrar?: boolean;
  id_contrato: number;
  numero_contrato: string;
  id_venta?: number;
  lote_codigo?: string;
  cliente_nombre: string;
  cliente_documento: string;
  cliente_telefono?: string;
  cliente_representante?: string | null;
  precio_total: number;
  inicial_abonado: number;
  total_pagado: number;
  saldo_pendiente: number;
  monto_vencido: number;
  cuotas_total: number;
  cuotas_pagadas: number;
  cuotas_vencidas: number;
  proxima_fecha?: string;
  proxima_monto?: number;
  dias_atraso: number;
  estado: string;
  inicial_pagado?: number | string;
  ejecutivo_nombre?: string | null;
}

export interface PagoComprador {
  tipo_persona?: string;
  representante_legal?: string | null;
  nombre: string;
  documento: string;
  rol?: string | null;
  dni_frente_url?: string | null;
  dni_reverso_url?: string | null;
}

export interface PagoCola {
  id: number;
  id_contrato: number;
  id_proyecto: number;
  numero_contrato: string;
  lote_codigo?: string;
  cliente_nombre: string;
  cliente_documento: string;
  numero_cuota?: number;
  monto: number;
  fecha_pago: string;
  metodo_pago?: string;
  numero_operacion?: string;
  comprobante_url?: string;
  estado: string;
  motivo_rechazo?: string;
  factura_tipo?: string;
  factura_numero?: string;
  factura_url?: string;
  registrado_por_nombre?: string;
  facturado_por_nombre?: string | null;
  corregido_por_nombre?: string | null;
  voucher_corregido_por_nombre?: string | null;
  editado_por_nombre?: string | null;
  voucher_editado_por_nombre?: string | null;
  created_at: string;
  concepto: string;
  detalle?: string | null;
  forma_pago?: string | null;
  origen?: 'pago' | 'separacion' | 'devolucion';
  validado_por_nombre?: string | null;
  id_separacion?: number | null;
  convertida?: boolean;
  de_venta?: boolean;
  sep_comprobante_tipo?: string | null;
  sep_comprobante_numero?: string | null;
  sep_comprobante_url?: string | null;
  lote_partida?: string | null;
  compradores?: PagoComprador[];
  documentos?: { tipo?: string | null; numero: string; archivo_url?: string | null }[];
}

export interface DocFacturaIn {
  tipo?: string;
  numero: string;
  archivo_url: string;
}

export interface PagoComprobanteIn {
  tipo?: string;
  numero?: string;
  archivo_url?: string;
  documentos?: DocFacturaIn[];
}

export interface CuotaSimulada {
  numero: number;
  fecha: string;
  capital: number | string;
  amortizacion: number | string;
  interes: number | string;
  acumulado: number | string;
  monto: number | string;
  ajustada?: boolean;
  requiere_pago?: boolean;
}

export interface EvaluacionVenta {
  interes_total?: number | string;
  cronograma?: CuotaSimulada[];
  cronograma_mensual?: CuotaSimulada[];
  motivos: { codigo: string; mensaje: string }[];
  requiere_autorizacion: boolean;
  plazo_meses: number;
  numero_cuotas: number;
  tea_aplicable: number | string;
  tcea?: number | string; tem?: number | string;
  monto_financiar: number | string;
  cuota_estimada: number | string;
}

export interface AutorizacionVenta {
  id: number;
  id_separacion: number;
  id_lote?: number;
  estado: string; // pendiente | aprobada | rechazada | usada
  motivos: { codigo: string; mensaje: string }[];
  propuesta: any;
  respuesta?: string;
  solicitado_por_nombre?: string;
  resuelto_por_nombre?: string;
  id_venta?: number;
  created_at: string;
  resuelto_at?: string;
}

export interface CotizacionAmortizacion {
  modalidad: string;
  fecha_efectiva: string;
  monto: number | string;
  capital_antes: number | string;
  interes_devengado: number | string;
  a_capital: number | string;
  capital_despues: number | string;
  cuota_anterior: number | string;
  cuota_nueva: number | string;
  cuotas_antes: number;
  cuotas_despues: number;
  ahorro_interes: number | string; 
  monto_cancelacion: number | string; 
  cronograma: CuotaSimulada[];
  cuotas_cubiertas?: number[]; 
  monto_cuotas_cubiertas?: number | string;
}


export interface CotizacionCancelacion {
  fecha_efectiva: string;
  con_interes: boolean;
  dias_interes: number;
  cuotas_vencidas: number[];
  monto_cuotas_vencidas: number | string;
  capital_pendiente: number | string;
  interes_devengado: number | string;
  credito_pagos_parciales: number | string;
  monto_total: number | string;
  cuotas_que_se_eliminan: number;
  ahorro_interes: number | string;
}

// ------------------------------------------------------------- PROFORMAS --

export interface Proforma {
  id: number;
  id_proyecto: number;
  id_lote: number;
  id_cliente?: number | null;
  lote_codigo?: string | null;
  manzana_nombre?: string | null;
  cliente_nombre: string;
  cliente_documento?: string | null;
  cliente_telefono?: string | null;
  tipo_pago?: string | null;
  precio_descontado?: number | string | null;
  precio_valido_hasta: string;
  importe?: number | string | null;
  fecha_emision: string;
  documento_url?: string | null;
  estado: string; // emitida | convertida
  id_separacion?: number | null;
  ejecutivo_nombre?: string | null;
  created_at?: string | null;
}

export interface ProformaCreate {
  id_lote: number;
  id_cliente?: number;
  prospecto_nombre?: string;
  prospecto_documento?: string;
  prospecto_telefono?: string;
  tipo_pago?: FormaPago;
  precio_descontado?: number;
  precio_valido_hasta: string;
  importe?: number;
}



// -------------------------------------------------------------- REPORTES --

export type AgruparReporte = 'dia' | 'semana' | 'mes' | 'anio';

export interface PuntoSerie {
  periodo: string;
  cantidad: number;
  monto: number;
}

export interface DashboardReportes {
  filtros: { desde: string; hasta: string; agrupar: AgruparReporte; id_ejecutivo: number | null };
  lotes: {
    total: number;
    libre: { cantidad: number; valor: number };
    separado: { cantidad: number; valor: number };
    vendido: { cantidad: number; valor: number };
    bloqueado: { cantidad: number; valor: number };
  };
  dinero: {
    cobrado_total: number;
    cobrado_pagos: number;
    cobrado_separaciones: number;
    en_caja: number;
    por_facturar: number;
    por_cobrar: number;
    en_financiamiento: number;
    saldo_contado: number;
    vencido: number;
  };
  separaciones_por_estado: Record<string, number>;
  series: {
    separaciones: PuntoSerie[];
    ventas: PuntoSerie[];
    contratos: PuntoSerie[];
    cobrado: PuntoSerie[];
  };
  proyeccion_cobros: PuntoSerie[];
  ejecutivos: {
    id: number;
    nombre: string;
    clientes: number;
    separaciones: number;
    ventas: number;
    monto_vendido: number;
  }[];
  total_clientes: number;
}


export interface ResumenDesistimiento {
  por_solicitar: { concepto: string; monto: number }[];
  devoluciones: { clave: string; concepto: string; monto: number; estado: string }[];
  puede_desistir: boolean;
  puede_cancelar: boolean;
  requiere_anulacion: boolean;
  motivo?: string | null;
}