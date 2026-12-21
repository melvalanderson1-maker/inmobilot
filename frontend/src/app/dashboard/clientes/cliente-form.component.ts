import { CommonModule } from '@angular/common';
import { Component, HostListener, OnDestroy, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { ClienteService } from '../../core/services/cliente.service';
import { ToastService } from '../../core/services/toast.service';
import { ClienteCreate, ClienteUpdate, EstadoCivil, TipoPersona } from '../../core/models';

import { BorradorService } from '../../core/services/borrador.service';

import { Subscription } from 'rxjs';
import { ApiService } from '../../core/services/api.service';


type FormCliente = {
  tipo_persona: TipoPersona;
  tipo_documento: string;
  numero_documento: string;
  nombres: string;
  apellidos: string;
  correo: string;
  telefono: string;
  direccion: string;
  dni_frente_url: string | null;
  dni_reverso_url: string | null;
  fecha_nacimiento: string;
  estado_civil: EstadoCivil | '';
  sexo: 'M' | 'F' | '';
  segundo_contacto_nombre: string;
  segundo_contacto_telefono: string;
  ruc: string;
  razon_social: string;
  representante_legal: string;
  representante_tipo_documento: string;
  representante_numero_documento: string;
};

type ConyugeCliente = {
  nombres: string;
  apellidos: string;
  numero_documento: string;
  telefono: string;
  direccion: string;
  dni_frente_url: string | null;
  dni_reverso_url: string | null;
};


interface Coincidencia {
  id: number;
  nombre: string;
  tipo_documento: string;
  numero_documento: string | null;
  registrado_por: string | null;
  activo: boolean;
  puede_ver: boolean;
}

interface ResultadoVerificacion {
  por_documento: Coincidencia | null;
  por_nombre: Coincidencia[];
}

@Component({
  selector: 'app-cliente-form',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './cliente-form.component.html',
  styleUrl: './cliente-form.component.css',
})
export class ClienteFormComponent implements OnInit, OnDestroy {
  idCliente: number | null = null;
  returnTo: string | null = null;
  idProyectoReturn: string | null = null;

  guardando = signal(false);
  cargando = signal(false);
  error = signal<string | null>(null);
  subiendoDniFrente = signal(false);
  subiendoDniReverso = signal(false);
  subiendoDniConyugeFrente = signal(false);
  subiendoDniConyugeReverso = signal(false);

  form: FormCliente = {
    tipo_persona: 'natural',
    tipo_documento: 'DNI',
    numero_documento: '',
    nombres: '',
    apellidos: '',
    correo: '',
    telefono: '',
    direccion: '',
    dni_frente_url: null,
    dni_reverso_url: null,
    fecha_nacimiento: '',
    estado_civil: '',
    sexo: '',
    segundo_contacto_nombre: '',
    segundo_contacto_telefono: '',
    ruc: '',
    razon_social: '',
    representante_legal: '',
    representante_tipo_documento: 'DNI',
    representante_numero_documento: '',
  };

  conyuge: ConyugeCliente = {
    nombres: '',
    apellidos: '',
    numero_documento: '',
    telefono: '',
    direccion: '',
    dni_frente_url: null,
    dni_reverso_url: null,
  };
  private estadoCivilOriginal: string = '';

  constructor(
    private borrador: BorradorService,
    private clienteService: ClienteService,
    private toastService: ToastService,
    private api: ApiService,
    private route: ActivatedRoute,
    private router: Router
  ) {}

  get esEdicion(): boolean {
    return this.idCliente !== null;
  }

  get esCasado(): boolean {
    return this.form.estado_civil === 'casado';
  }


    private get claveBorrador(): string {
    return this.esEdicion ? `cliente-${this.idCliente}` : 'cliente-nuevo';
  }

  guardarBorrador(): void {
    if (this.cargando()) return;
    this.borrador.guardar(this.claveBorrador, { form: this.form, conyuge: this.conyuge });
  }

  private restaurarBorrador(): void {
    const b = this.borrador.leer<{ form: FormCliente; conyuge: ConyugeCliente }>(this.claveBorrador);
    if (!b) return;
    this.form = { ...this.form, ...b.form };
    this.conyuge = { ...this.conyuge, ...b.conyuge };
    this.toastService.exito('Se recuperó un borrador sin guardar');
    this.alEscribirDatos();
  }


    private base = '';
  private salidaLibre = false;

  private instantanea(): string {
    return JSON.stringify({ form: this.form, conyuge: this.conyuge });
  }

  private marcarBase(): void {
    this.base = this.instantanea();
  }

  tieneCambiosSinGuardar(): boolean {
    return !this.salidaLibre && !this.cargando() && this.base !== '' && this.instantanea() !== this.base;
  }

  @HostListener('window:beforeunload', ['$event'])
  avisarAlCerrar(e: BeforeUnloadEvent): void {
    if (this.tieneCambiosSinGuardar()) {
      e.preventDefault();
      e.returnValue = '';
    }
  }


  // ---------- Aviso de cliente duplicado ----------
  duplicado = signal<Coincidencia | null>(null);
  similares = signal<Coincidencia[]>([]);
  verificando = signal(false);
  private timerVerif: any;
  private reqVerif?: Subscription;

  /** Se llama cada vez que cambia documento, nombre, apellidos, RUC o razón social. Espera 450 ms. */
  alEscribirDatos(): void {
    clearTimeout(this.timerVerif);
    this.timerVerif = setTimeout(() => this.verificarDuplicado(), 450);
  }

  private verificarDuplicado(): void {
    const esJuridica = this.form.tipo_persona === 'juridica';
    const doc = (esJuridica ? this.form.ruc : this.form.numero_documento).trim();
    const docValido = esJuridica
      ? /^\d{11}$/.test(doc)
      : this.form.tipo_documento === 'DNI'
        ? /^\d{8}$/.test(doc)
        : doc.length >= 6;

    const nombres = (esJuridica ? this.form.razon_social : this.form.nombres).trim();
    const apellidos = esJuridica ? '' : this.form.apellidos.trim();
    const nombreValido = esJuridica ? nombres.length >= 4 : nombres.length >= 3 && apellidos.length >= 3;

    this.reqVerif?.unsubscribe();
    if (!docValido && !nombreValido) {
      this.duplicado.set(null);
      this.similares.set([]);
      this.verificando.set(false);
      return;
    }

    const params: Record<string, string | number> = {};
    if (docValido) params['documento'] = doc;
    if (nombreValido) {
      params['nombres'] = nombres;
      if (apellidos) params['apellidos'] = apellidos;
    }
    if (this.esEdicion) params['excluir_id'] = this.idCliente!;

    this.verificando.set(true);
    this.reqVerif = this.api.get<ResultadoVerificacion>('/clientes/verificar', params).subscribe({
      next: (r) => {
        this.duplicado.set(docValido ? r.por_documento : null);
        this.similares.set(nombreValido ? r.por_nombre : []);
        this.verificando.set(false);
      },
      error: () => this.verificando.set(false),
    });
  }

  /** Usa el cliente que ya existe en vez de crear uno nuevo. */
  usarExistente(c: Coincidencia): void {
    this.borrador.borrar(this.claveBorrador);
    this.salidaLibre = true;
    if (this.returnTo) {
      const queryParams: Record<string, string> = { id_cliente: String(c.id) };
      if (this.idProyectoReturn) queryParams['id_proyecto'] = this.idProyectoReturn;
      this.router.navigate([this.returnTo], { queryParams });
    } else {
      this.router.navigate(['/dashboard/clientes', c.id]);
    }
  }

  ngOnDestroy(): void {
    clearTimeout(this.timerVerif);
    this.reqVerif?.unsubscribe();
  }
  // ---------- fin aviso de duplicado ----------

  ngOnInit(): void {
    const idParam = this.route.snapshot.paramMap.get('id');
    this.idCliente = idParam ? Number(idParam) : null;

    if (!this.idCliente) {
      this.marcarBase();
      this.restaurarBorrador();
    }

    this.route.queryParams.subscribe((params) => {
      this.returnTo = params['returnTo'] ?? null;
      this.idProyectoReturn = params['id_proyecto'] ?? null;
      if (params['documento'] && !this.esEdicion) {
        this.form.numero_documento = params['documento'];
      }
    });

    if (this.idCliente) {
      this.cargando.set(true);
      this.clienteService.obtener(this.idCliente).subscribe({
        next: (c) => {
          this.form = {
            tipo_persona: c.tipo_persona,
            tipo_documento: c.tipo_documento,
            numero_documento: c.numero_documento,
            nombres: c.nombres,
            apellidos: c.apellidos,
            correo: c.correo ?? '',
            telefono: c.telefono ?? '',
            direccion: c.direccion ?? '',
            dni_frente_url: c.dni_frente_url ?? null,
            dni_reverso_url: c.dni_reverso_url ?? null,
            fecha_nacimiento: c.fecha_nacimiento ?? '',
            estado_civil: c.estado_civil ?? '',
            sexo: (c.sexo ?? '') as 'M' | 'F' | '',
            segundo_contacto_nombre: c.segundo_contacto_nombre ?? '',
            segundo_contacto_telefono: c.segundo_contacto_telefono ?? '',
            ruc: c.ruc ?? '',
            razon_social: c.razon_social ?? '',
            representante_legal: c.representante_legal ?? '',
            representante_tipo_documento: c.representante_tipo_documento ?? 'DNI',
            representante_numero_documento: c.representante_numero_documento ?? '',
          };

          this.estadoCivilOriginal = c.estado_civil ?? '';
          if (c.conyuge) {
            this.conyuge = {
              nombres: c.conyuge.nombres,
              apellidos: c.conyuge.apellidos,
              numero_documento: c.conyuge.numero_documento,
              telefono: c.conyuge.telefono ?? '',
              direccion: c.conyuge.direccion ?? '',
              dni_frente_url: c.conyuge.dni_frente_url ?? null,
              dni_reverso_url: c.conyuge.dni_reverso_url ?? null,
            };
          }

          this.marcarBase();
          this.restaurarBorrador();
          this.cargando.set(false);
        },
        error: () => this.cargando.set(false),
      });
    }
  }

  onDniFrenteSeleccionado(event: Event): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    if (!archivo) return;

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.subiendoDniFrente.set(true);

    this.clienteService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.form.dni_frente_url = res.url;
        this.guardarBorrador();
        this.subiendoDniFrente.set(false);
      },
      error: (err) => {
        this.subiendoDniFrente.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el DNI (frente)');
      },
    });
    input.value = '';
  }

  onDniReversoSeleccionado(event: Event): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    if (!archivo) return;

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.subiendoDniReverso.set(true);

    this.clienteService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.form.dni_reverso_url = res.url;
        this.guardarBorrador();
        this.subiendoDniReverso.set(false);
      },
      error: (err) => {
        this.subiendoDniReverso.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el DNI (reverso)');
      },
    });
    input.value = '';
  }



    onDniConyugeFrenteSeleccionado(event: Event): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    if (!archivo) return;

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.subiendoDniConyugeFrente.set(true);

    this.clienteService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.conyuge.dni_frente_url = res.url;
        this.guardarBorrador();
        this.subiendoDniConyugeFrente.set(false);
      },
      error: (err) => {
        this.subiendoDniConyugeFrente.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el DNI del cónyuge (frente)');
      },
    });
    input.value = '';
  }

  onDniConyugeReversoSeleccionado(event: Event): void {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    if (!archivo) return;

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.subiendoDniConyugeReverso.set(true);

    this.clienteService.subirArchivo(formData).subscribe({
      next: (res) => {
        this.conyuge.dni_reverso_url = res.url;
        this.guardarBorrador();
        this.subiendoDniConyugeReverso.set(false);
      },
      error: (err) => {
        this.subiendoDniConyugeReverso.set(false);
        this.toastService.error(err?.error?.detail ?? 'No se pudo subir el DNI del cónyuge (reverso)');
      },
    });
    input.value = '';
  }

  private validar(): string | null {
    if (this.form.tipo_persona === 'juridica') {
      if (!this.form.ruc?.trim() || !this.form.razon_social?.trim() || !this.form.representante_legal?.trim()) {
        return 'RUC, razón social y representante legal son obligatorios';
      }
      if (!/^\d{11}$/.test(this.form.ruc.trim())) {
        return 'El RUC debe tener 11 dígitos';
      }
      if (!this.form.representante_numero_documento?.trim()) {
        return 'Indica el número de documento del representante legal';
      }
      if (this.form.representante_tipo_documento === 'DNI' && !/^\d{8}$/.test(this.form.representante_numero_documento.trim())) {
        return 'El DNI del representante debe tener 8 dígitos';
      }
    } else {
      if (!this.form.nombres.trim() || !this.form.apellidos.trim()) {
        return 'Nombres y apellidos son obligatorios';
      }

      if (!this.form.sexo) {
        return 'Indica el sexo del cliente (se usa para redactar el contrato)';
      }
      if (this.form.tipo_documento === 'DNI' && !/^\d{8}$/.test(this.form.numero_documento.trim())) {
        return 'El DNI debe tener 8 dígitos';
      }
    }
    if (!this.form.dni_frente_url) {
      return this.form.tipo_persona === 'natural'
        ? 'Sube el archivo del DNI del cliente (frente y reverso)'
        : 'Sube el archivo del DNI del representante legal (frente y reverso)';
    }
    if (this.esCasado) {
      if (!this.conyuge.nombres.trim() || !this.conyuge.apellidos.trim() || !this.conyuge.numero_documento.trim()) {
        return 'Si el estado civil es casado, completa los datos del cónyuge';
      }
      if (!this.conyuge.dni_frente_url) {
        return 'Sube el archivo del DNI del cónyuge (frente y reverso)';
      }
    }
    if (!this.form.telefono.trim()) return 'El teléfono es obligatorio';
    if (!this.form.direccion.trim()) return 'La dirección es obligatoria';
    return null;
  }

  guardar(): void {
    if (this.duplicado()) {
      this.error.set('Este documento ya está registrado. Usa el cliente existente.');
      return;
    }
    const errorValidacion = this.validar();
    if (errorValidacion) {
      this.error.set(errorValidacion);
      return;
    }
    if (
      this.esEdicion &&
      this.estadoCivilOriginal === 'casado' &&
      this.form.estado_civil !== 'casado' &&
      !confirm('Al cambiar el estado civil se eliminará el registro del cónyuge. ¿Continuar?')
    ) {
      return;
    }

    this.error.set(null);
    this.guardando.set(true);

    const conyugePayload = this.esCasado
      ? {
          ...this.conyuge,
          telefono: this.conyuge.telefono || undefined,
          direccion: this.conyuge.direccion || undefined,
          dni_frente_url: this.conyuge.dni_frente_url || undefined,
          dni_reverso_url: this.conyuge.dni_reverso_url || undefined,
        }
      : undefined;

    if (this.esEdicion) {
      const esJuridicaEd = this.form.tipo_persona === 'juridica';
      const payload: ClienteUpdate = {
        tipo_documento: esJuridicaEd ? 'RUC' : this.form.tipo_documento,
        numero_documento: esJuridicaEd ? this.form.ruc.trim() : this.form.numero_documento.trim(),
        ...(esJuridicaEd
          ? {}
          : { nombres: this.form.nombres.trim(), apellidos: this.form.apellidos.trim() }),
        correo: this.form.correo.trim() || null,
        telefono: this.form.telefono,
        direccion: this.form.direccion,
        dni_frente_url: this.form.dni_frente_url || undefined,
        dni_reverso_url: this.form.dni_reverso_url || undefined,
        fecha_nacimiento: this.form.fecha_nacimiento || null,
        estado_civil: (this.form.estado_civil || null) as EstadoCivil | null,
        sexo: (this.form.sexo || null) as 'M' | 'F' | null,
        segundo_contacto_nombre: this.form.segundo_contacto_nombre.trim() || null,
        segundo_contacto_telefono: this.form.segundo_contacto_telefono.trim() || null,
        ruc: this.form.ruc.trim() || null,
        razon_social: this.form.razon_social.trim() || null,
        representante_legal: this.form.representante_legal.trim() || null,
        representante_tipo_documento: this.form.representante_tipo_documento || null,
        representante_numero_documento: this.form.representante_numero_documento.trim() || null,
        conyuge: conyugePayload,
      };
      this.clienteService.actualizar(this.idCliente!, payload).subscribe({
        next: () => {
          this.guardando.set(false);
          this.borrador.borrar(this.claveBorrador);
          this.salidaLibre = true;
          this.toastService.exito('Cliente actualizado correctamente');
          this.router.navigate(['/dashboard/clientes', this.idCliente]);
        },
        error: (err) => {
          this.guardando.set(false);
          const mensaje = err?.error?.detail ?? 'No se pudo actualizar el cliente';
          this.error.set(mensaje);
          this.toastService.error(mensaje);
        },
      });
    } else {
      const esJuridica = this.form.tipo_persona === 'juridica';
      const payload: ClienteCreate = {
        tipo_persona: this.form.tipo_persona,
        tipo_documento: esJuridica ? 'RUC' : this.form.tipo_documento,
        numero_documento: esJuridica ? this.form.ruc.trim() : this.form.numero_documento.trim(),
        nombres: this.form.nombres.trim(),
        apellidos: this.form.apellidos.trim(),
        correo: this.form.correo || undefined,
        telefono: this.form.telefono,
        direccion: this.form.direccion,
        dni_frente_url: this.form.dni_frente_url || undefined,
        dni_reverso_url: this.form.dni_reverso_url || undefined,
        fecha_nacimiento: this.form.fecha_nacimiento || undefined,
        estado_civil: (this.form.estado_civil || undefined) as EstadoCivil | undefined,
        sexo: (this.form.sexo || undefined) as 'M' | 'F' | undefined,
        segundo_contacto_nombre: this.form.segundo_contacto_nombre || undefined,
        segundo_contacto_telefono: this.form.segundo_contacto_telefono || undefined,
        ruc: this.form.ruc || undefined,
        razon_social: this.form.razon_social || undefined,
        representante_legal: this.form.representante_legal || undefined,
        representante_tipo_documento: this.form.representante_tipo_documento || undefined,
        representante_numero_documento: this.form.representante_numero_documento || undefined,
        conyuge: conyugePayload,
      };
      this.clienteService.crear(payload).subscribe({
        next: (cliente) => {
          this.guardando.set(false);
          this.borrador.borrar(this.claveBorrador);
          this.salidaLibre = true;
          this.toastService.exito('Cliente creado correctamente');
          if (this.returnTo) {
            const queryParams: Record<string, string> = { id_cliente: String(cliente.id) };
            if (this.idProyectoReturn) queryParams['id_proyecto'] = this.idProyectoReturn;
            this.router.navigate([this.returnTo], { queryParams });
          } else {
            this.router.navigate(['/dashboard/clientes', cliente.id]);
          }
        },
        error: (err) => {
          this.guardando.set(false);
          const mensaje = err?.error?.detail ?? 'No se pudo crear el cliente';
          this.error.set(mensaje);
          this.toastService.error(mensaje);
        },
      });
    }
  }

  cancelar(): void {
    this.borrador.borrar(this.claveBorrador);
    this.salidaLibre = true;
    if (this.esEdicion) {
      this.router.navigate(['/dashboard/clientes', this.idCliente]);
    } else {
      this.router.navigate(['/dashboard/clientes']);
    }
  }
}