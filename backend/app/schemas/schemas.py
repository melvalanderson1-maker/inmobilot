from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, EmailStr, Field, model_validator

from app.models.models import (
    EstadoLoteEnum, FormaPagoEnum, EstadoContratoEnum, RolClienteContratoEnum,
    EstadoCuotaEnum, TipoDocumentoEnum, EstadoLeadEnum, OrigenLeadEnum,
    EstadoSeparacionEnum,
)


class ORMBase(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------- AUTH ----

class LoginRequest(BaseModel):
    correo: EmailStr
    password: str


class ModuloOut(ORMBase):
    id: int
    clave: str
    nombre: str
    ruta: str


class RolOut(ORMBase):
    id: int
    clave: str
    nombre: str


class UsuarioMeOut(ORMBase):
    id: int
    nombre: str
    correo: EmailStr
    telefono: Optional[str] = None
    rol: RolOut
    id_empresa: Optional[int] = None
    modulos: list[ModuloOut] = []
    acciones: list[str] = []
    proyectos: list[int] = []


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    usuario: UsuarioMeOut


# ------------------------------------------------------------ EMPRESAS ----

class EmpresaOut(ORMBase):
    id: int
    razon_social: str
    ruc: Optional[str] = None
    nombre_comercial: str
    slug: str
    logo_url: Optional[str] = None
    activo: bool


# ----------------------------------------------------------- PROYECTOS ----

class ProyectoCreate(BaseModel):
    nombre: str
    slug: str
    departamento: Optional[str] = None
    provincia: Optional[str] = None
    distrito: Optional[str] = None
    descripcion: Optional[str] = None
    logo_url: Optional[str] = None
    moneda: str = "PEN"


class ProyectoOut(ORMBase):
    id: int
    id_empresa: int
    nombre: str
    slug: str
    departamento: Optional[str] = None
    provincia: Optional[str] = None
    distrito: Optional[str] = None
    descripcion: Optional[str] = None
    logo_url: Optional[str] = None
    moneda: str
    activo: bool


class EtapaCreate(BaseModel):
    id_proyecto: int
    nombre: str
    partida_registral: str
    sunarp_url: Optional[str] = None
    orden: Optional[int] = 0


class EtapaUpdate(BaseModel):
    nombre: Optional[str] = None
    partida_registral: Optional[str] = None
    sunarp_url: Optional[str] = None
    orden: Optional[int] = None


class EtapaOut(ORMBase):
    id: int
    id_proyecto: int
    nombre: str
    partida_registral: str
    sunarp_url: Optional[str] = None
    orden: int


class ManzanaCreate(BaseModel):
    id_proyecto: int
    id_etapa: int
    nombre: str


class ManzanaOut(ORMBase):
    id: int
    id_proyecto: int
    id_etapa: int
    nombre: str
    etapa: Optional[EtapaOut] = None


# --------------------------------------------------------------- LOTES ----

class LoteImagenOut(ORMBase):
    id: int
    url: str
    orden: int
    es_portada: bool


class LoteImagenCreate(BaseModel):
    url: str
    es_portada: bool = False
    orden: int = 0

class LoteCreate(BaseModel):
    id_proyecto: int
    id_manzana: int
    codigo: str
    ubicacion_lote: Optional[str] = None
    perimetro: Optional[Decimal] = None
    area_m2: Decimal
    precio_m2_base: Optional[Decimal] = None
    precio_total_base: Optional[Decimal] = None
    precio_m2_contado: Optional[Decimal] = None
    precio_total_contado: Optional[Decimal] = None
    precio_m2_financiado: Optional[Decimal] = None
    inicial_financiado: Optional[Decimal] = None
    monto_financiado: Optional[Decimal] = None
    precio_total_financiado: Optional[Decimal] = None
    inicial_financiado_60c: Optional[Decimal] = None
    cuota_mensual_60c: Optional[Decimal] = None
    frontis: Optional[str] = None
    frente_colindante: Optional[str] = None
    frente_medida: Optional[Decimal] = None
    derecha_colindante: Optional[str] = None
    derecha_medida: Optional[Decimal] = None
    izquierda_colindante: Optional[str] = None
    izquierda_medida: Optional[Decimal] = None
    fondo_colindante: Optional[str] = None
    fondo_medida: Optional[Decimal] = None
    partida_registral: Optional[str] = None
    sunarp_url: Optional[str] = None
    orden: Optional[int] = None
    servicios: Optional[dict] = None


class LoteUpdate(BaseModel):
    ubicacion_lote: Optional[str] = None
    mapa_x: Optional[Decimal] = None
    mapa_y: Optional[Decimal] = None
    perimetro: Optional[Decimal] = None
    area_m2: Optional[Decimal] = None
    precio_m2_base: Optional[Decimal] = None
    precio_total_base: Optional[Decimal] = None
    precio_m2_contado: Optional[Decimal] = None
    precio_total_contado: Optional[Decimal] = None
    precio_m2_financiado: Optional[Decimal] = None
    inicial_financiado: Optional[Decimal] = None
    monto_financiado: Optional[Decimal] = None
    precio_total_financiado: Optional[Decimal] = None
    inicial_financiado_60c: Optional[Decimal] = None
    cuota_mensual_60c: Optional[Decimal] = None
    frontis: Optional[str] = None
    frente_colindante: Optional[str] = None
    frente_medida: Optional[Decimal] = None
    derecha_colindante: Optional[str] = None
    derecha_medida: Optional[Decimal] = None
    izquierda_colindante: Optional[str] = None
    izquierda_medida: Optional[Decimal] = None
    fondo_colindante: Optional[str] = None
    fondo_medida: Optional[Decimal] = None
    partida_registral: Optional[str] = None
    sunarp_url: Optional[str] = None
    orden: Optional[int] = None
    activo: Optional[bool] = None
    servicios: Optional[dict] = None


class LoteEstadoUpdate(BaseModel):
    estado: EstadoLoteEnum
    observacion: Optional[str] = None


class LoteOut(ORMBase):
    id: int
    id_proyecto: int
    id_manzana: int
    codigo: str
    ubicacion_lote: Optional[str] = None
    mapa_x: Optional[Decimal] = None
    mapa_y: Optional[Decimal] = None
    perimetro: Optional[Decimal] = None
    area_m2: Decimal
    precio_m2_base: Optional[Decimal] = None
    precio_total_base: Optional[Decimal] = None
    precio_m2_contado: Optional[Decimal] = None
    precio_total_contado: Optional[Decimal] = None
    precio_m2_financiado: Optional[Decimal] = None
    inicial_financiado: Optional[Decimal] = None
    monto_financiado: Optional[Decimal] = None
    precio_total_financiado: Optional[Decimal] = None
    inicial_financiado_60c: Optional[Decimal] = None
    cuota_mensual_60c: Optional[Decimal] = None
    frontis: Optional[str] = None
    frente_colindante: Optional[str] = None
    frente_medida: Optional[Decimal] = None
    derecha_colindante: Optional[str] = None
    derecha_medida: Optional[Decimal] = None
    izquierda_colindante: Optional[str] = None
    izquierda_medida: Optional[Decimal] = None
    fondo_colindante: Optional[str] = None
    fondo_medida: Optional[Decimal] = None
    estado: EstadoLoteEnum
    partida_registral: Optional[str] = None
    sunarp_url: Optional[str] = None
    activo: bool
    imagenes: list[LoteImagenOut] = []
    creado_por_nombre: Optional[str] = None
    actualizado_por_nombre: Optional[str] = None
    servicios: Optional[dict] = None

    @staticmethod
    def desde_lote(lote) -> "LoteOut":
        data = LoteOut.model_validate(lote)
        data.creado_por_nombre = lote.usuario_creador.nombre if lote.usuario_creador else None
        data.actualizado_por_nombre = lote.usuario_actualizador.nombre if lote.usuario_actualizador else None
        return data


class LotePublicoOut(ORMBase):
    """Lo que se muestra en el sitio público. sunarp_url se expone a
    propósito (partida registral) porque el negocio decidió mostrarla
    como respaldo legal al público; sigue sin exponerse nada de clientes,
    contratos ni pagos."""
    id: int
    codigo: str
    ubicacion_lote: Optional[str] = None
    mapa_x: Optional[Decimal] = None
    mapa_y: Optional[Decimal] = None
    perimetro: Optional[Decimal] = None
    frontis: Optional[str] = None
    area_m2: Decimal
    precio_total_base: Optional[Decimal] = None
    precio_total_contado: Optional[Decimal] = None
    precio_total_financiado: Optional[Decimal] = None
    estado: EstadoLoteEnum
    imagenes: list[LoteImagenOut] = []
    sunarp_url: Optional[str] = None
    servicios: Optional[dict] = None


# ------------------------------------------------------------- CLIENTES ---

class ClienteConyugeIn(BaseModel):
    nombres: str
    apellidos: str
    numero_documento: str
    telefono: Optional[str] = None
    direccion: Optional[str] = None
    dni_frente_url: Optional[str] = None
    dni_reverso_url: Optional[str] = None

class ClienteConyugeOut(ORMBase):
    id: int
    nombres: str
    apellidos: str
    numero_documento: str
    telefono: Optional[str] = None
    direccion: Optional[str] = None
    dni_frente_url: Optional[str] = None
    dni_reverso_url: Optional[str] = None

class ClienteCreate(BaseModel):
    tipo_persona: str = "natural"  # natural | juridica
    tipo_documento: str = "DNI"
    numero_documento: str
    nombres: str
    apellidos: str
    correo: Optional[EmailStr] = None
    telefono: Optional[str] = None
    direccion: Optional[str] = None
    dni_frente_url: Optional[str] = None
    dni_reverso_url: Optional[str] = None
    fecha_nacimiento: Optional[date] = None
    estado_civil: Optional[str] = None  # soltero | casado | viudo | divorciado
    sexo: Optional[str] = None
    segundo_contacto_nombre: Optional[str] = None
    segundo_contacto_telefono: Optional[str] = None
    ruc: Optional[str] = None
    razon_social: Optional[str] = None
    representante_legal: Optional[str] = None
    representante_tipo_documento: Optional[str] = None
    representante_numero_documento: Optional[str] = None
    conyuge: Optional[ClienteConyugeIn] = None

    @model_validator(mode="after")
    def _validar_segun_tipo(self):
        if self.tipo_persona == "juridica":
            if not self.ruc or not self.razon_social or not self.representante_legal:
                raise ValueError("Persona jurídica requiere RUC, razón social y representante legal")
            if not self.representante_tipo_documento or not self.representante_numero_documento:
                raise ValueError("Debes indicar el tipo y número de documento del representante legal")
        if not self.dni_frente_url:
            if self.tipo_persona == "natural":
                raise ValueError("Debes subir el archivo del DNI del cliente (frente y reverso)")
            raise ValueError("Debes subir el archivo del DNI del representante legal (frente y reverso)")
        if self.estado_civil == "casado":
            if not self.conyuge:
                raise ValueError("Si el estado civil es casado, los datos del cónyuge son obligatorios")
            if not self.conyuge.dni_frente_url:
                raise ValueError("Debes subir el archivo del DNI del cónyuge (frente y reverso)")
        return self


class ClienteUpdate(BaseModel):
    tipo_documento: Optional[str] = None
    numero_documento: Optional[str] = None
    nombres: Optional[str] = None
    apellidos: Optional[str] = None
    correo: Optional[EmailStr] = None
    telefono: Optional[str] = None
    direccion: Optional[str] = None
    dni_frente_url: Optional[str] = None
    dni_reverso_url: Optional[str] = None
    fecha_nacimiento: Optional[date] = None
    estado_civil: Optional[str] = None
    sexo: Optional[str] = None
    segundo_contacto_nombre: Optional[str] = None
    segundo_contacto_telefono: Optional[str] = None
    ruc: Optional[str] = None
    razon_social: Optional[str] = None
    representante_legal: Optional[str] = None
    representante_tipo_documento: Optional[str] = None
    representante_numero_documento: Optional[str] = None
    activo: Optional[bool] = None
    conyuge: Optional[ClienteConyugeIn] = None


class ClienteOut(ORMBase):
    id: int
    tipo_persona: str
    tipo_documento: str
    numero_documento: str
    nombres: str
    apellidos: str
    correo: Optional[str] = None
    telefono: Optional[str] = None
    direccion: Optional[str] = None
    dni_frente_url: Optional[str] = None
    dni_reverso_url: Optional[str] = None
    fecha_nacimiento: Optional[date] = None
    estado_civil: Optional[str] = None
    sexo: Optional[str] = None
    segundo_contacto_nombre: Optional[str] = None
    segundo_contacto_telefono: Optional[str] = None
    ruc: Optional[str] = None
    razon_social: Optional[str] = None
    representante_legal: Optional[str] = None
    representante_tipo_documento: Optional[str] = None
    representante_numero_documento: Optional[str] = None
    activo: bool
    created_at: datetime
    conyuge: Optional[ClienteConyugeOut] = None
    id_usuario_registro: Optional[int] = None
    creado_por_nombre: Optional[str] = None


class ClienteHistorialSeparacionOut(ORMBase):
    id: int
    id_proyecto: int
    estado: EstadoSeparacionEnum
    importe: Decimal
    created_at: datetime
    lote_codigo: Optional[str] = None


class ClienteDetalleOut(ClienteOut):
    separaciones: list[ClienteHistorialSeparacionOut] = []
    es_editable: bool = True


# ------------------------------------------------------------ CONTRATOS ---

class ContratoClienteIn(BaseModel):
    id_cliente: Optional[int] = None
    cliente_nuevo: Optional[ClienteCreate] = None
    rol: RolClienteContratoEnum = RolClienteContratoEnum.titular


class ContratoCreate(BaseModel):
    numero_contrato: str
    id_lote: int
    fecha_contrato: date
    precio_total: Decimal
    inicial_abonado: Decimal = Decimal("0")
    fecha_abono: Optional[date] = None
    tiene_interes: bool = False
    forma_pago: FormaPagoEnum
    frecuencia_cuota: str = "mensual"  # "mensual" | "anual"
    saldo_financiado: Decimal = Decimal("0")
    numero_cuotas: int = 0
    tea: Optional[Decimal] = None
    tcea: Optional[Decimal] = None
    tem: Optional[Decimal] = None
    fecha_inicio_interes: Optional[date] = None
    tipo_contrato: Optional[str] = None
    observaciones: Optional[str] = None
    clientes: list[ContratoClienteIn]


class ContratoLoteOut(ORMBase):
    id: int
    codigo: str
    ubicacion_lote: Optional[str] = None


def _nombre_mostrar(c) -> str:
    """Nombre para pantalla: razón social si es empresa; nombres y apellidos si es persona."""
    if c.tipo_persona == "juridica":
        return (c.razon_social or c.nombres or "").strip()
    return f"{c.nombres} {c.apellidos}".strip()


class ContratoClienteOut(ORMBase):
    id_cliente: int
    nombres: str
    apellidos: str
    numero_documento: str
    rol: RolClienteContratoEnum
    nombre: str = ""
    tipo_persona: str = "natural"
    representante_legal: Optional[str] = None


_ETIQ_UBICACION = {
    "notaria": "Notaría",
    "juez_de_paz": "Juez de Paz",
    "municipalidad": "Municipalidad",
    "archivo_central": "Archivo Central",
    "oficina_mazamari": "Oficina Mazamari",
    "oficina_huancayo": "Oficina Huancayo",
    "otro": "Otro",
}
_ETIQ_TRAMITE = {"pendiente": "Pendiente", "en_proceso": "En proceso", "concretado": "Concretado"}


def _ubicacion_vigente(venta):
    """Último registro de ubicación de la venta -> (texto de ubicación, texto de estado)."""
    if not venta or not venta.ubicaciones:
        return None, None
    u = max(venta.ubicaciones, key=lambda x: (x.created_at or datetime.min, x.id))
    texto = _ETIQ_UBICACION.get(u.ubicacion, u.ubicacion)
    if u.notaria_nombre:
        texto = f"{texto} · {u.notaria_nombre}"
    return texto, _ETIQ_TRAMITE.get(u.estado_tramite, u.estado_tramite)


def _fase_venta(venta):
    """Fase documental según los documentos ya subidos (no depende del enum de la BD)."""
    if not venta:
        return None
    estado = venta.estado.value if hasattr(venta.estado, "value") else str(venta.estado)
    if estado in ("finalizada", "cancelada", "anulada"):
        return estado
    if venta.titulo_url:
        return "titulada"
    if venta.escritura_url or estado == "escriturada":
        return "escriturada"
    if venta.documento_firmado_url:
        return "documento_firmado"
    if venta.documento_generado_url:
        return "documento_generado"
    return "iniciada"

class ContratoOut(ORMBase):
    id: int
    numero_contrato: str
    id_lote: int
    id_proyecto: int
    fecha_contrato: date
    precio_total: Decimal
    inicial_abonado: Decimal
    forma_pago: FormaPagoEnum
    saldo_financiado: Decimal
    numero_cuotas: int
    tipo_contrato: Optional[str] = None
    observaciones: Optional[str] = None
    estado: EstadoContratoEnum
    frecuencia_cuota: str
    tiene_interes: bool = False
    tea: Optional[Decimal] = None
    lote: Optional[ContratoLoteOut] = None
    clientes: list[ContratoClienteOut] = []
    id_venta: Optional[int] = None
    fase_documental: Optional[str] = None
    ubicacion_actual: Optional[str] = None
    tramite_actual: Optional[str] = None
    id_ejecutivo: Optional[int] = None
    ejecutivo_nombre: Optional[str] = None
    separacion_ejecutivo_nombre: Optional[str] = None



    @staticmethod
    def desde_contrato(contrato) -> "ContratoOut":
        venta = getattr(contrato, "venta", None)
        ubic, tramite = _ubicacion_vigente(venta)
        return ContratoOut(
            id_venta=venta.id if venta else None,
            fase_documental=_fase_venta(venta),
            ubicacion_actual=ubic,
            tramite_actual=tramite,
            id=contrato.id,
            id_ejecutivo=contrato.id_usuario_registro,
            ejecutivo_nombre=contrato.registrador.nombre if contrato.registrador else None,
            numero_contrato=contrato.numero_contrato,
            id_lote=contrato.id_lote,
            id_proyecto=contrato.id_proyecto,
            fecha_contrato=contrato.fecha_contrato,
            precio_total=contrato.precio_total,
            inicial_abonado=contrato.inicial_abonado,
            forma_pago=contrato.forma_pago,
            saldo_financiado=contrato.saldo_financiado,
            numero_cuotas=contrato.numero_cuotas,
            tipo_contrato=contrato.tipo_contrato,
            observaciones=contrato.observaciones,
            estado=contrato.estado,
            frecuencia_cuota=contrato.frecuencia_cuota,
            tiene_interes=bool(contrato.tiene_interes),
            tea=contrato.tea,
            lote=ContratoLoteOut(
                id=contrato.lote.id,
                codigo=contrato.lote.codigo,
                ubicacion_lote=contrato.lote.ubicacion_lote,
            ) if contrato.lote else None,
            clientes=[
                ContratoClienteOut(
                    id_cliente=cc.id_cliente,
                    nombres=cc.cliente.nombres,
                    apellidos=cc.cliente.apellidos,
                    numero_documento=cc.cliente.numero_documento,
                    rol=cc.rol,
                    nombre=_nombre_mostrar(cc.cliente),
                    tipo_persona=cc.cliente.tipo_persona,
                    representante_legal=cc.cliente.representante_legal,
                )
                for cc in contrato.clientes_rel
            ],
        )


class CronogramaOut(ORMBase):
    id: int
    numero_cuota: int
    fecha_pago_programada: date
    capital: Optional[Decimal] = None
    amortizacion: Optional[Decimal] = None
    interes_mensual: Optional[Decimal] = None
    interes_acumulado: Optional[Decimal] = None
    monto_cuota: Decimal
    requiere_pago: bool
    estado: EstadoCuotaEnum
    monto_pagado: Decimal
    fecha_pago_real: Optional[date] = None
    numero_pago: Optional[int] = None  # N° de cuota que ve el cliente (1, 2, 3...); solo en filas que se pagan


class PagoCreate(BaseModel):
    id_cuota: Optional[int] = None
    cantidad_cuotas: Optional[int] = Field(default=None, ge=1, le=60)  # pagar las N primeras cuotas pendientes
    abono_libre: bool = False  # el monto se reparte solo en cascada entre las cuotas pendientes (permite pagos parciales)
    monto: Decimal
    fecha_pago: date
    metodo_pago: Optional[str] = None
    numero_operacion: Optional[str] = None
    comprobante_url: str
    observacion: Optional[str] = None
    # adelanto = cuotas tal como están | amortizar_cuota = abona a capital y baja la cuota
    # | amortizar_plazo = abona a capital y mantiene la cuota (termina antes)
    modalidad: Literal["adelanto", "amortizar_cuota", "amortizar_plazo", "cancelar"] = "adelanto"


class PagoOut(ORMBase):
    id: int
    id_cuota: Optional[int] = None
    id_contrato: int
    monto: Decimal
    fecha_pago: date
    metodo_pago: Optional[str] = None
    numero_operacion: Optional[str] = None
    comprobante_url: Optional[str] = None
    estado: str = "validado"
    motivo_rechazo: Optional[str] = None
    factura_tipo: Optional[str] = None
    factura_numero: Optional[str] = None
    factura_url: Optional[str] = None
    observacion: Optional[str] = None
    tipo: str = "cuota"
    cuota_desde: Optional[int] = None
    cuota_hasta: Optional[int] = None
    modalidad: str = "adelanto"
    detalle_amortizacion: Optional[dict] = None
    documentos_fact: Optional[list[dict]] = None


class PagoHistorialOut(PagoOut):
    """Pago del historial de un contrato, con horas y responsables."""
    created_at: Optional[datetime] = None
    registrado_por: Optional[int] = None          # ← NUEVA
    registrado_por: Optional[int] = None
    registrado_por_nombre: Optional[str] = None
    validado_por_nombre: Optional[str] = None
    validado_at: Optional[datetime] = None
    facturado_por_nombre: Optional[str] = None
    facturado_at: Optional[datetime] = None
    corregido_por_nombre: Optional[str] = None
    voucher_corregido_por_nombre: Optional[str] = None
    voucher_corregido_at: Optional[datetime] = None
    voucher_corregido_motivo: Optional[str] = None


class PagoRechazo(BaseModel):
    motivo: str


class PagoUpdate(BaseModel):
    monto: Optional[Decimal] = Field(default=None, gt=0)
    fecha_pago: Optional[date] = None
    metodo_pago: Optional[str] = Field(default=None, max_length=40)
    numero_operacion: Optional[str] = Field(default=None, max_length=60)
    comprobante_url: Optional[str] = None
    observacion: Optional[str] = None

class RehacerPagoIn(BaseModel):
    motivo: str = Field(min_length=5, max_length=200)
    monto: Optional[Decimal] = Field(default=None, gt=0)
    fecha_pago: Optional[date] = None
    metodo_pago: Optional[str] = Field(default=None, max_length=40)
    numero_operacion: Optional[str] = Field(default=None, max_length=60)
    voucher_url: Optional[str] = None


class DocFacturaIn(BaseModel):
    tipo: Optional[str] = None  # boleta | factura | recibo | nota_credito
    numero: str
    archivo_url: str


class DocFacturaOut(BaseModel):
    tipo: Optional[str] = None
    numero: str
    archivo_url: Optional[str] = None


class PagoComprobanteIn(BaseModel):
    tipo: Optional[str] = None
    numero: Optional[str] = None
    archivo_url: Optional[str] = None
    documentos: Optional[list[DocFacturaIn]] = None


class ReversionValidacionIn(BaseModel):
    motivo: str = Field(min_length=5, max_length=300)


class CorreccionComprobanteIn(BaseModel):
    tipo: Optional[str] = None  # boleta | factura | recibo (no aplica a nota de crédito)
    numero: Optional[str] = Field(default=None, max_length=60)
    archivo_url: Optional[str] = None
    documentos: Optional[list[DocFacturaIn]] = None
    motivo: str = Field(min_length=5, max_length=300)


class CorreccionVoucherDevolucionIn(BaseModel):
    metodo_pago: Optional[str] = Field(default=None, max_length=40)
    numero_operacion: Optional[str] = Field(default=None, max_length=60)
    voucher_url: Optional[str] = None
    motivo: str = Field(min_length=5, max_length=300)


class PagoCompradorOut(BaseModel):
    nombre: str
    documento: str = ""
    rol: Optional[str] = None
    dni_frente_url: Optional[str] = None
    dni_reverso_url: Optional[str] = None
    tipo_persona: str = "natural"
    representante_legal: Optional[str] = None


class PagoColaOut(BaseModel):
    id: int
    id_contrato: int
    id_proyecto: int
    numero_contrato: str
    lote_codigo: Optional[str] = None
    cliente_nombre: str
    cliente_documento: str
    numero_cuota: Optional[int] = None
    monto: Decimal
    fecha_pago: date
    metodo_pago: Optional[str] = None
    numero_operacion: Optional[str] = None
    comprobante_url: Optional[str] = None
    estado: str
    motivo_rechazo: Optional[str] = None
    factura_tipo: Optional[str] = None
    factura_numero: Optional[str] = None
    factura_url: Optional[str] = None
    registrado_por_nombre: Optional[str] = None
    facturado_por_nombre: Optional[str] = None
    validado_at: Optional[datetime] = None    # cuándo validó Caja (o ejecutó la devolución)
    facturado_at: Optional[datetime] = None   # cuándo se emitió el comprobante / nota de crédito
    corregido_por_nombre: Optional[str] = None
    voucher_corregido_por_nombre: Optional[str] = None
    editado_por_nombre: Optional[str] = None
    voucher_editado_por_nombre: Optional[str] = None
    concepto: str = "Pago"  # Inicial | Cuota N | Pago a cuenta
    detalle: Optional[str] = None  # ej. "Inicial de la venta #16"
    forma_pago: Optional[str] = None  # contado | credito
    created_at: datetime
    origen: str = "pago"            # "pago" | "separacion" | "devolucion"
    id_separacion: Optional[int] = None
    convertida: bool = False        # separación ya convertida en venta
    validado_por_nombre: Optional[str] = None
    sep_comprobante_tipo: Optional[str] = None
    sep_comprobante_numero: Optional[str] = None
    sep_comprobante_url: Optional[str] = None
    lote_partida: Optional[str] = None
    compradores: list[PagoCompradorOut] = []
    documentos: list[DocFacturaOut] = []


# ----------------------------------------------------------------- LEADS --

class LeadCreatePublic(BaseModel):
    id_proyecto: int
    id_lote: Optional[int] = None
    nombre: str
    telefono: str
    correo: Optional[EmailStr] = None
    mensaje: Optional[str] = None
    origen: OrigenLeadEnum = OrigenLeadEnum.web


class LeadUpdate(BaseModel):
    estado: Optional[EstadoLeadEnum] = None
    id_ejecutivo_asignado: Optional[int] = None


class LeadOut(ORMBase):
    id: int
    id_proyecto: int
    id_lote: Optional[int] = None
    nombre: Optional[str] = None
    telefono: Optional[str] = None
    correo: Optional[str] = None
    mensaje: Optional[str] = None
    origen: OrigenLeadEnum
    estado: EstadoLeadEnum
    id_ejecutivo_asignado: Optional[int] = None
    created_at: datetime


class LeadSeguimientoCreate(BaseModel):
    nota: str


class LeadSeguimientoOut(ORMBase):
    id: int
    id_lead: int
    id_usuario: Optional[int] = None
    nota: Optional[str] = None
    created_at: datetime


# --------------------------------------------------------- NOTIFICACIONES -

class NotificacionOut(ORMBase):
    id: int
    tipo: str
    titulo: str
    mensaje: Optional[str] = None
    data: Optional[dict[str, Any]] = None
    leido: bool
    created_at: datetime



# ----------------------------------------------------------------- USUARIOS

class UsuarioCreate(BaseModel):
    nombre: str
    correo: EmailStr
    password: str
    telefono: Optional[str] = None
    id_rol: int
    id_empresa: Optional[int] = None
    proyectos: list[int] = []


class UsuarioUpdate(BaseModel):
    nombre: Optional[str] = None
    correo: Optional[EmailStr] = None
    password: Optional[str] = None
    telefono: Optional[str] = None
    id_rol: Optional[int] = None
    activo: Optional[bool] = None
    proyectos: Optional[list[int]] = None


class UsuarioOut(ORMBase):
    id: int
    nombre: str
    correo: EmailStr
    telefono: Optional[str] = None
    tiene_firma: bool = False
    id_rol: int
    rol: RolOut
    id_empresa: Optional[int] = None
    activo: bool
    created_at: datetime
    proyectos: list[int] = []

    @staticmethod
    def desde_usuario(usuario) -> "UsuarioOut":
        return UsuarioOut(
            id=usuario.id,
            nombre=usuario.nombre,
            correo=usuario.correo,
            telefono=usuario.telefono,
            tiene_firma=bool(usuario.firma_archivo),
            id_rol=usuario.id_rol,
            rol=RolOut.model_validate(usuario.rol),
            id_empresa=usuario.id_empresa,
            activo=usuario.activo,
            created_at=usuario.created_at,
            proyectos=[p.id for p in usuario.proyectos],
        )


# ---------------------------------------------------------- SEPARACIONES --

class SeparacionCreate(BaseModel):
    id_lote: int
    id_cliente: int
    fecha_inicio: date
    fecha_vencimiento: date
    importe: Decimal = Field(gt=0)
    motivo: Optional[str] = None
    tipo_pago: Optional[FormaPagoEnum] = None
    notas: Optional[str] = None
    dni_frente_url: str
    dni_reverso_url: Optional[str] = None
    voucher_url: str
    voucher_numero: str = Field(min_length=1, max_length=60)
    medio_pago: str = Field(min_length=1, max_length=40)
    proforma_url: Optional[str] = None
    agenda_fecha: Optional[datetime] = None
    precio_valido_hasta: date
    precio_descontado: Optional[Decimal] = Field(default=None, gt=0)
    id_proforma: Optional[int] = None  # proforma rápida que origina esta separación

    @model_validator(mode="after")
    def _validar_fechas(self):
        if self.fecha_vencimiento < self.fecha_inicio:
            raise ValueError("La fecha de vencimiento no puede ser anterior a la fecha inicial")
        if self.precio_valido_hasta < self.fecha_inicio:
            raise ValueError("La validez del precio no puede ser anterior a la fecha inicial")
        return self

class SeparacionUpdate(BaseModel):
    id_lote: Optional[int] = None
    id_cliente: Optional[int] = None
    fecha_inicio: Optional[date] = None
    fecha_vencimiento: Optional[date] = None
    importe: Optional[Decimal] = Field(default=None, gt=0)
    motivo: Optional[str] = None
    tipo_pago: Optional[FormaPagoEnum] = None
    notas: Optional[str] = None
    agenda_fecha: Optional[datetime] = None
    dni_frente_url: Optional[str] = None
    dni_reverso_url: Optional[str] = None
    voucher_url: Optional[str] = None
    voucher_numero: Optional[str] = Field(default=None, max_length=60)
    medio_pago: Optional[str] = Field(default=None, max_length=40)
    proforma_url: Optional[str] = None
    contrato_url: Optional[str] = None
    contrato_firmado_url: Optional[str] = None
    precio_valido_hasta: Optional[date] = None
    precio_descontado: Optional[Decimal] = Field(default=None, gt=0)


class ProformaCreate(BaseModel):
    id_lote: int
    id_cliente: Optional[int] = None
    prospecto_nombre: Optional[str] = Field(default=None, max_length=150)
    prospecto_documento: Optional[str] = Field(default=None, max_length=20)
    prospecto_telefono: Optional[str] = Field(default=None, max_length=20)
    tipo_pago: Optional[FormaPagoEnum] = None
    precio_descontado: Optional[Decimal] = Field(default=None, gt=0)
    precio_valido_hasta: date
    importe: Optional[Decimal] = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _validar_interesado(self):
        if not self.id_cliente and not (self.prospecto_nombre or "").strip():
            raise ValueError("Indica el cliente o, al menos, el nombre del interesado")
        return self


class ProformaOut(ORMBase):
    id: int
    id_proyecto: int
    id_lote: int
    id_cliente: Optional[int] = None
    lote_codigo: Optional[str] = None
    manzana_nombre: Optional[str] = None
    cliente_nombre: str = ""
    cliente_documento: Optional[str] = None
    cliente_telefono: Optional[str] = None
    tipo_pago: Optional[str] = None
    precio_descontado: Optional[Decimal] = None
    precio_valido_hasta: date
    importe: Optional[Decimal] = None
    fecha_emision: date
    documento_url: Optional[str] = None
    estado: str
    id_separacion: Optional[int] = None
    ejecutivo_nombre: Optional[str] = None
    created_at: Optional[datetime] = None

    @classmethod
    def desde_proforma(cls, pf) -> "ProformaOut":
        cli = pf.cliente
        if cli is not None:
            nombre = f"{cli.nombres} {cli.apellidos}".strip()
            documento, telefono = cli.numero_documento, cli.telefono
        else:
            nombre, documento, telefono = pf.prospecto_nombre or "", pf.prospecto_documento, pf.prospecto_telefono
        return cls(
            id=pf.id, id_proyecto=pf.id_proyecto, id_lote=pf.id_lote, id_cliente=pf.id_cliente,
            lote_codigo=pf.lote.codigo if pf.lote else None,
            manzana_nombre=pf.lote.manzana_nombre if pf.lote else None,
            cliente_nombre=nombre, cliente_documento=documento, cliente_telefono=telefono,
            tipo_pago=pf.tipo_pago, precio_descontado=pf.precio_descontado,
            precio_valido_hasta=pf.precio_valido_hasta, importe=pf.importe, fecha_emision=pf.fecha_emision,
            documento_url=pf.documento_url, estado=pf.estado, id_separacion=pf.id_separacion,
            ejecutivo_nombre=pf.ejecutivo.nombre if pf.ejecutivo else None, created_at=pf.created_at,
        )


class SeparacionRechazo(BaseModel):
    motivo: str


class ComprobanteCreate(BaseModel):
    tipo: Optional[str] = None
    numero: Optional[str] = None
    archivo_url: Optional[str] = None
    documentos: Optional[list[DocFacturaIn]] = None


class ComprobanteOut(ORMBase):
    id: int
    tipo: str
    numero: str
    archivo_url: str
    created_at: datetime


class DevolucionCreate(BaseModel):
    monto: Decimal = Field(gt=0)
    sustento: str
    continua_venta: bool = False


class DevolucionResolver(BaseModel):
    aprobar: bool
    respuesta: Optional[str] = None


class DevolucionEjecutar(BaseModel):
    numero_operacion: str
    voucher_url: str
    metodo_pago: Optional[str] = None


class DevolucionNotaCredito(BaseModel):
    numero: Optional[str] = None
    archivo_url: Optional[str] = None
    documentos: Optional[list[DocFacturaIn]] = None


class VentaDesistir(BaseModel):
    motivo: str
    anulacion_url: Optional[str] = Field(default=None, max_length=300)


class VentaCompradorIn(BaseModel):
    id_cliente: int
    rol: RolClienteContratoEnum = RolClienteContratoEnum.copropietario
    motivo: Optional[str] = Field(default=None, max_length=300)  # obligatorio si el documento ya está firmado

class DevolucionOut(ORMBase):
    id: int
    monto: Decimal
    sustento: str
    estado: str
    fecha_solicitud: Optional[date] = None
    fecha_resolucion: Optional[datetime] = None
    respuesta: Optional[str] = None
    continua_venta: bool = False
    metodo_pago: Optional[str] = None
    numero_operacion: Optional[str] = None
    voucher_url: Optional[str] = None
    fecha_ejecucion: Optional[datetime] = None
    nota_credito_numero: Optional[str] = None
    nota_credito_url: Optional[str] = None
    fecha_nota_credito: Optional[datetime] = None
    documentos_fact: Optional[list[dict]] = None

class SeparacionClienteOut(ORMBase):
    id: int
    numero_documento: str
    nombres: str
    apellidos: str
    telefono: Optional[str] = None
    tipo_persona: str = "natural"
    razon_social: Optional[str] = None
    ruc: Optional[str] = None
    representante_legal: Optional[str] = None


class SeparacionLoteOut(ORMBase):
    id: int
    codigo: str
    ubicacion_lote: Optional[str] = None
    manzana_nombre: Optional[str] = None
    perimetro: Optional[Decimal] = None
    frontis: Optional[str] = None
    sunarp_url: Optional[str] = None
    area_m2: Decimal
    partida_registral: Optional[str] = None
    precio_total_base: Optional[Decimal] = None
    precio_total_contado: Optional[Decimal] = None
    precio_total_financiado: Optional[Decimal] = None
    estado: EstadoLoteEnum


class SeparacionOut(ORMBase):
    id: int
    id_proyecto: int
    id_lote: int
    id_cliente: int
    id_ejecutivo: int
    fecha_inicio: date
    fecha_vencimiento: date
    importe: Decimal
    motivo: Optional[str] = None
    tipo_pago: Optional[FormaPagoEnum] = None
    notas: Optional[str] = None
    dni_frente_url: str
    dni_reverso_url: Optional[str] = None
    voucher_url: str
    voucher_numero: Optional[str] = None
    medio_pago: Optional[str] = None
    precio_valido_hasta: Optional[date] = None
    precio_descontado: Optional[Decimal] = None
    proforma_url: Optional[str] = None
    contrato_url: Optional[str] = None
    contrato_firmado_url: Optional[str] = None
    estado: EstadoSeparacionEnum
    motivo_rechazo: Optional[str] = None
    agenda_fecha: Optional[datetime] = None
    fecha_conversion: Optional[date] = None
    created_at: datetime
    cliente: Optional[SeparacionClienteOut] = None
    lote: Optional[SeparacionLoteOut] = None
    ejecutivo_nombre: Optional[str] = None
    validado_por_nombre: Optional[str] = None
    comprobantes: list[ComprobanteOut] = []
    devoluciones: list[DevolucionOut] = []

    @staticmethod
    def desde_separacion(s) -> "SeparacionOut":
        data = SeparacionOut.model_validate(s)
        data.ejecutivo_nombre = s.ejecutivo.nombre if s.ejecutivo else None
        data.validado_por_nombre = s.validador.nombre if s.validador else None
        return data


# ----------------------------------------------------------------- VENTAS -

class VentaClienteIn(BaseModel):
    id_cliente: Optional[int] = None
    cliente_nuevo: Optional[ClienteCreate] = None
    rol: RolClienteContratoEnum = RolClienteContratoEnum.titular


class PagoPrevioIn(BaseModel):
    monto: Decimal
    fecha: date
    numero_operacion: Optional[str] = Field(default=None, max_length=50)
    voucher_url: Optional[str] = Field(default=None, max_length=300)


class CuotaPersonalizadaIn(BaseModel):
    fecha: date
    monto: Optional[Decimal] = Field(default=None, gt=0)  # vacío = el sistema la calcula


class DatosCreditoIn(BaseModel):
    inicial_monto: Decimal
    fecha_deposito: date
    numero_operacion: str
    plazo_meses: int = 24
    frecuencia_cuota: str = "mensual"  # mensual | bimestral | trimestral | semestral | unico
    tasa_interes: Decimal = Decimal("25")  # interés compensatorio por mora (aparece en el documento)
    tea_financiamiento: Optional[Decimal] = None  # interés del financiamiento; vacío = según regla
    observaciones: Optional[str] = None
    voucher_url: Optional[str] = Field(default=None, max_length=300)
    cuotas_personalizadas: Optional[list[CuotaPersonalizadaIn]] = Field(default=None, max_length=60)


class VentaCreate(BaseModel):
    id_separacion: Optional[int] = None
    id_lote: Optional[int] = None  # obligatorio si no viene de una separación
    forma_pago: FormaPagoEnum
    precio_total: Decimal
    clientes: list[VentaClienteIn] = []
    pagos_previos: list[PagoPrevioIn] = []
    datos_credito: Optional[DatosCreditoIn] = None
    fecha_limite_saldo: Optional[date] = None  # contado: fecha para pagar el saldo restante


class VentaClienteOut(ORMBase):
    id_cliente: int
    nombres: str
    apellidos: str
    numero_documento: str
    rol: RolClienteContratoEnum
    nombre: str = ""
    tipo_persona: str = "natural"
    representante_legal: Optional[str] = None


class VentaLoteOut(ORMBase):
    id: int
    codigo: str
    manzana_nombre: Optional[str] = None
    area_m2: Decimal
    perimetro: Optional[Decimal] = None
    frontis: Optional[str] = None
    partida_registral: Optional[str] = None
    sunarp_url: Optional[str] = None


class DocumentoFirmadoIn(BaseModel):
    url: str


class DocumentoLegalIn(BaseModel):
    tipo: Literal["escritura", "titulo"]
    url: str = Field(max_length=300)

class GenerarDocumentoIn(BaseModel):
    firmante: Literal["gerente", "apoderado"] = "gerente"

class DocumentoUbicacionCreate(BaseModel):
    tipo_documento: str
    ubicacion: str
    notaria_nombre: Optional[str] = None
    estado_tramite: str = "en_proceso"
    numero_tramite: Optional[str] = None
    numero_titulo: Optional[str] = None
    fecha_ingreso: Optional[date] = None
    observaciones: Optional[str] = None


class DocumentoUbicacionOut(ORMBase):
    id: int
    tipo_documento: str
    ubicacion: str
    notaria_nombre: Optional[str] = None
    estado_tramite: str
    numero_tramite: Optional[str] = None
    numero_titulo: Optional[str] = None
    fecha_ingreso: Optional[date] = None
    fecha_actualizacion: Optional[date] = None
    observaciones: Optional[str] = None
    created_at: datetime


class VentaOut(ORMBase):
    id: int
    id_proyecto: int
    id_lote: int
    id_separacion: Optional[int] = None
    id_contrato: Optional[int] = None
    forma_pago: FormaPagoEnum
    precio_total: Decimal
    estado: str
    documento_generado_url: Optional[str] = None
    documento_firmado_url: Optional[str] = None
    escritura_url: Optional[str] = None
    titulo_url: Optional[str] = None
    anulacion_url: Optional[str] = None
    created_at: datetime
    lote: Optional[VentaLoteOut] = None
    clientes: list[VentaClienteOut] = []
    ubicaciones: list[DocumentoUbicacionOut] = []
    pagos_previos: Optional[list] = None
    datos_credito: Optional[dict] = None

    fecha_limite_saldo: Optional[date] = None
    motivo_desistimiento: Optional[str] = None
    fecha_desistimiento: Optional[datetime] = None

    @staticmethod
    def desde_venta(venta) -> "VentaOut":
        data = VentaOut.model_validate(venta)
        if venta.lote:
            data.lote = VentaLoteOut(
                id=venta.lote.id, codigo=venta.lote.codigo,
                manzana_nombre=venta.lote.manzana_nombre,
                area_m2=venta.lote.area_m2, perimetro=venta.lote.perimetro,
                frontis=venta.lote.frontis, partida_registral=venta.lote.partida_registral,
                sunarp_url=venta.lote.sunarp_url,
            )
        data.clientes = [
            VentaClienteOut(
                id_cliente=vc.id_cliente, nombres=vc.cliente.nombres,
                apellidos=vc.cliente.apellidos, numero_documento=vc.cliente.numero_documento,
                rol=vc.rol,
                nombre=_nombre_mostrar(vc.cliente),
                tipo_persona=vc.cliente.tipo_persona,
                representante_legal=vc.cliente.representante_legal,
            )
            for vc in venta.clientes_rel
        ]
        return data


class VentaIntercambioLotes(BaseModel):
    id_venta_a: int
    id_venta_b: int
    motivo: str = Field(min_length=5, max_length=300)


class IntercambioLotesOut(BaseModel):
    venta_a: VentaOut
    venta_b: VentaOut


# --------------------------------------------------- CONFIGURACIÓN LEGAL --

class EmpresaConfigOut(ORMBase):
    ruc: Optional[str] = None
    representante_legal_nombre: Optional[str] = None
    representante_legal_dni: Optional[str] = None
    representante_legal_estado_civil: Optional[str] = None
    partida_poderes: Optional[str] = None
    representante_legal_genero: Optional[str] = None
    representante_legal_domicilio: Optional[str] = None
    representante_legal_ocupacion: Optional[str] = None
    apoderado_nombre: Optional[str] = None
    apoderado_dni: Optional[str] = None
    apoderado_genero: Optional[str] = None
    apoderado_estado_civil: Optional[str] = None
    apoderado_ocupacion: Optional[str] = None
    apoderado_domicilio: Optional[str] = None
    apoderado_partida_poderes: Optional[str] = None
    oficina_registral: Optional[str] = None
    domicilio_fiscal: Optional[str] = None
    cuenta_bancaria: Optional[str] = None
    banco: Optional[str] = None
    ciudad_firma_contratos: Optional[str] = None


class EmpresaConfigUpdate(BaseModel):
    ruc: Optional[str] = None
    representante_legal_nombre: Optional[str] = None
    representante_legal_dni: Optional[str] = None
    representante_legal_estado_civil: Optional[str] = None
    partida_poderes: Optional[str] = None
    representante_legal_genero: Optional[str] = None
    representante_legal_domicilio: Optional[str] = None
    representante_legal_ocupacion: Optional[str] = None
    apoderado_nombre: Optional[str] = None
    apoderado_dni: Optional[str] = None
    apoderado_genero: Optional[str] = None
    apoderado_estado_civil: Optional[str] = None
    apoderado_ocupacion: Optional[str] = None
    apoderado_domicilio: Optional[str] = None
    apoderado_partida_poderes: Optional[str] = None
    oficina_registral: Optional[str] = None
    domicilio_fiscal: Optional[str] = None
    cuenta_bancaria: Optional[str] = None
    banco: Optional[str] = None
    ciudad_firma_contratos: Optional[str] = None


# --------------------------------------------------------------- COBRANZA --

class CobranzaFilaOut(BaseModel):
    id_contrato: int
    numero_contrato: str
    id_venta: Optional[int] = None
    lote_codigo: Optional[str] = None
    cliente_nombre: str
    cliente_documento: str
    cliente_telefono: Optional[str] = None
    cliente_representante: Optional[str] = None
    precio_total: Decimal
    inicial_abonado: Decimal
    total_pagado: Decimal
    inicial_pagado: Decimal = Decimal("0")
    ejecutivo_nombre: Optional[str] = None
    saldo_pendiente: Decimal
    monto_vencido: Decimal
    cuotas_total: int
    cuotas_pagadas: int
    cuotas_vencidas: int
    proxima_fecha: Optional[date] = None
    proxima_monto: Optional[Decimal] = None
    dias_atraso: int = 0
    estado: str
    periodo_monto: Optional[Decimal] = None
    periodo_cuotas: int = 0
    cancela_en_periodo: bool = False
    falta_cerrar: bool = False


# ------------------------------------------------- EVALUACIÓN Y AUTORIZACIÓN --

class CuotaSimuladaOut(BaseModel):
    numero: int
    fecha: date
    capital: Decimal
    amortizacion: Decimal
    interes: Decimal
    acumulado: Decimal
    monto: Decimal
    ajustada: bool = False
    requiere_pago: bool = True


class EvaluacionVentaOut(BaseModel):
    motivos: list[dict]
    requiere_autorizacion: bool
    plazo_meses: int = 0
    numero_cuotas: int = 0
    tea_aplicable: Decimal = Decimal("0")
    monto_financiar: Decimal = Decimal("0")
    cuota_estimada: Decimal = Decimal("0")
    interes_total: Decimal = Decimal("0")
    cronograma: list[CuotaSimuladaOut] = []
    cronograma_mensual: list[CuotaSimuladaOut] = []


class CotizacionCancelacionOut(BaseModel):
    fecha_efectiva: date
    con_interes: bool
    dias_interes: int
    cuotas_vencidas: list[int] = []
    monto_cuotas_vencidas: Decimal
    capital_pendiente: Decimal
    interes_devengado: Decimal
    credito_pagos_parciales: Decimal
    monto_total: Decimal
    cuotas_que_se_eliminan: int
    ahorro_interes: Decimal

class CotizacionAmortizacionOut(BaseModel):
    modalidad: str
    fecha_efectiva: date
    monto: Decimal
    capital_antes: Decimal
    interes_devengado: Decimal
    a_capital: Decimal
    capital_despues: Decimal
    cuota_anterior: Decimal
    cuota_nueva: Decimal
    cuotas_antes: int
    cuotas_despues: int
    ahorro_interes: Decimal
    monto_cancelacion: Decimal
    cronograma: list[CuotaSimuladaOut] = []
    cuotas_cubiertas: list[int] = []  # cuotas vencidas que este mismo pago cubre primero (N° visible)
    monto_cuotas_cubiertas: Decimal = Decimal("0")


class AutorizacionResolver(BaseModel):
    aprobar: bool
    respuesta: Optional[str] = None


class AutorizacionVentaOut(ORMBase):
    id: int
    id_separacion: Optional[int] = None
    id_lote: Optional[int] = None
    estado: str
    motivos: list[dict]
    propuesta: dict
    respuesta: Optional[str] = None
    solicitado_por_nombre: Optional[str] = None
    resuelto_por_nombre: Optional[str] = None
    id_venta: Optional[int] = None
    created_at: datetime
    resuelto_at: Optional[datetime] = None

    @staticmethod
    def desde_autorizacion(a) -> "AutorizacionVentaOut":
        data = AutorizacionVentaOut.model_validate(a)
        data.solicitado_por_nombre = a.solicitante.nombre if a.solicitante else None
        data.resuelto_por_nombre = a.resolutor.nombre if a.resolutor else None
        return data