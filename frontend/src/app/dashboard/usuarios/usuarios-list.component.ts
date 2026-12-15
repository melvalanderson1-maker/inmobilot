import { CommonModule } from '@angular/common';
import { Component, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { UsuarioService } from '../../core/services/usuario.service';
import { Usuario, UsuarioCreate, UsuarioUpdate, Rol, Proyecto } from '../../core/models';

interface AccionCatalogo {
  clave: string;
  nombre: string;
}

interface ModuloCatalogo {
  clave: string;
  nombre: string;
  acciones: AccionCatalogo[];
}

@Component({
  selector: 'app-usuarios-list',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './usuarios-list.component.html',
  styleUrl: './usuarios-list.component.css',
})
export class UsuariosListComponent implements OnInit {
  usuarios = signal<Usuario[]>([]);
  roles = signal<Rol[]>([]);
  proyectosDisponibles = signal<Proyecto[]>([]);
  cargando = signal(true);

  modalAbierto = signal(false);
  editando = signal<Usuario | null>(null);
  guardando = signal(false);
  subiendoFirma = signal(false);
  error = signal<string | null>(null);

  nombre = '';
  correo = '';
  password = '';
  telefono = '';
  idRol: number | null = null;
  proyectosSeleccionados = new Set<number>();

  catalogo = signal<ModuloCatalogo[]>([]);
  modulosSeleccionados = new Set<string>();
  accionesSeleccionadas = new Set<string>();
  cargandoPermisos = signal(false);
  guardandoPermisos = signal(false);
  permisosOk = signal(false);
  esAdminEditado = signal(false);

  constructor(
    private usuarioService: UsuarioService,
    private api: ApiService,
    private auth: AuthService
  ) {}

  ngOnInit(): void {
    this.cargarUsuarios();
    this.usuarioService.listarRoles().subscribe((roles) => this.roles.set(roles));
    this.api.get<Proyecto[]>('/proyectos').subscribe((proyectos) => this.proyectosDisponibles.set(proyectos));

    if (this.auth.usuario()?.rol.clave === 'admin') {
      this.api.get<ModuloCatalogo[]>('/permisos/catalogo').subscribe({
        next: (catalogo) => this.catalogo.set(catalogo),
        error: () => this.catalogo.set([]),
      });
    }
  }

  cargarUsuarios(): void {
    this.cargando.set(true);
    this.usuarioService.listar().subscribe({
      next: (usuarios) => {
        this.usuarios.set(usuarios);
        this.cargando.set(false);
      },
      error: () => this.cargando.set(false),
    });
  }

  abrirNuevo(): void {
    this.editando.set(null);
    this.nombre = '';
    this.correo = '';
    this.password = '';
    this.telefono = '';
    this.idRol = null;
    this.proyectosSeleccionados = new Set();
    this.modulosSeleccionados = new Set();
    this.accionesSeleccionadas = new Set();
    this.esAdminEditado.set(false);
    this.permisosOk.set(false);
    this.error.set(null);
    this.modalAbierto.set(true);
  }

  abrirEditar(usuario: Usuario): void {
    this.editando.set(usuario);
    this.nombre = usuario.nombre;
    this.correo = usuario.correo;
    this.password = '';
    this.telefono = usuario.telefono ?? '';
    this.idRol = usuario.id_rol;
    this.proyectosSeleccionados = new Set(usuario.proyectos);
    this.permisosOk.set(false);
    this.cargarPermisos(usuario.id);
    this.error.set(null);
    this.modalAbierto.set(true);
  }

  cerrarModal(): void {
    this.modalAbierto.set(false);
  }

  toggleProyecto(idProyecto: number): void {
    if (this.proyectosSeleccionados.has(idProyecto)) {
      this.proyectosSeleccionados.delete(idProyecto);
    } else {
      this.proyectosSeleccionados.add(idProyecto);
    }
  }

  estaSeleccionado(idProyecto: number): boolean {
    return this.proyectosSeleccionados.has(idProyecto);
  }

  guardar(): void {
    if (!this.nombre || !this.correo || !this.idRol) {
      this.error.set('Completa nombre, correo y rol');
      return;
    }

    const usuarioActual = this.editando();
    const proyectos = Array.from(this.proyectosSeleccionados);
    this.guardando.set(true);
    this.error.set(null);

    if (usuarioActual) {
      const payload: UsuarioUpdate = {
        nombre: this.nombre,
        correo: this.correo,
        telefono: this.telefono || undefined,
        id_rol: this.idRol,
        proyectos,
      };
      if (this.password) payload.password = this.password;

      this.usuarioService.actualizar(usuarioActual.id, payload).subscribe({
        next: () => {
          this.guardando.set(false);
          this.modalAbierto.set(false);
          this.cargarUsuarios();
        },
        error: (err) => {
          this.guardando.set(false);
          this.error.set(err?.error?.detail ?? 'Error al actualizar');
        },
      });
    } else {
      if (!this.password) {
        this.guardando.set(false);
        this.error.set('La contraseña es obligatoria para un usuario nuevo');
        return;
      }
      const payload: UsuarioCreate = {
        nombre: this.nombre,
        correo: this.correo,
        password: this.password,
        telefono: this.telefono || undefined,
        id_rol: this.idRol,
        proyectos,
      };

      this.usuarioService.crear(payload).subscribe({
        next: () => {
          this.guardando.set(false);
          this.modalAbierto.set(false);
          this.cargarUsuarios();
        },
        error: (err) => {
          this.guardando.set(false);
          this.error.set(err?.error?.detail ?? 'Error al crear');
        },
      });
    }
  }

  onFirmaSeleccionada(event: Event): void {
    const usuario = this.editando();
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    input.value = '';
    if (!usuario || !archivo) return;

    if (!['image/png', 'image/jpeg'].includes(archivo.type)) {
      this.error.set('La firma debe ser una imagen PNG o JPG');
      return;
    }
    if (archivo.size > 2 * 1024 * 1024) {
      this.error.set('La firma debe pesar menos de 2 MB');
      return;
    }

    const formData = new FormData();
    formData.append('archivo', archivo);
    this.error.set(null);
    this.subiendoFirma.set(true);
    this.api.post<Usuario>(`/usuarios/${usuario.id}/firma`, formData).subscribe({
      next: (res) => {
        this.subiendoFirma.set(false);
        this.editando.set(res);
        this.cargarUsuarios();
      },
      error: (err) => {
        this.subiendoFirma.set(false);
        this.error.set(err?.error?.detail ?? 'No se pudo subir la firma');
      },
    });
  }

  eliminarFirma(): void {
    const usuario = this.editando();
    if (!usuario || !confirm(`¿Quitar la firma de ${usuario.nombre}?`)) return;
    this.error.set(null);
    this.subiendoFirma.set(true);
    this.api.delete<Usuario>(`/usuarios/${usuario.id}/firma`).subscribe({
      next: (res) => {
        this.subiendoFirma.set(false);
        this.editando.set(res);
        this.cargarUsuarios();
      },
      error: (err) => {
        this.subiendoFirma.set(false);
        this.error.set(err?.error?.detail ?? 'No se pudo quitar la firma');
      },
    });
  }

  cargarPermisos(idUsuario: number): void {
    this.modulosSeleccionados = new Set();
    this.accionesSeleccionadas = new Set();
    this.esAdminEditado.set(false);
    if (this.catalogo().length === 0) return;
    this.cargandoPermisos.set(true);
    this.api
      .get<{ es_admin: boolean; modulos: string[]; acciones: string[] }>(`/permisos/usuarios/${idUsuario}`)
      .subscribe({
        next: (r) => {
          this.esAdminEditado.set(r.es_admin);
          this.modulosSeleccionados = new Set(r.modulos);
          this.accionesSeleccionadas = new Set(r.acciones);
          this.cargandoPermisos.set(false);
        },
        error: () => this.cargandoPermisos.set(false),
      });
  }

  moduloActivo(mod: ModuloCatalogo): boolean {
    return this.modulosSeleccionados.has(mod.clave);
  }

  alternarModulo(mod: ModuloCatalogo): void {
    if (this.moduloActivo(mod)) {
      this.modulosSeleccionados.delete(mod.clave);
      mod.acciones.forEach((a) => this.accionesSeleccionadas.delete(a.clave)); // sin módulo no hay acciones
    } else {
      this.modulosSeleccionados.add(mod.clave);
    }
  }

  alternarAccion(accion: AccionCatalogo): void {
    if (this.accionesSeleccionadas.has(accion.clave)) {
      this.accionesSeleccionadas.delete(accion.clave);
    } else {
      this.accionesSeleccionadas.add(accion.clave);
    }
  }

  guardarPermisos(): void {
    const usuario = this.editando();
    if (!usuario || this.esAdminEditado()) return;
    this.guardandoPermisos.set(true);
    this.permisosOk.set(false);
    this.error.set(null);
    this.api
      .post<{ modulos: string[]; acciones: string[] }>(`/permisos/usuarios/${usuario.id}`, {
        modulos: Array.from(this.modulosSeleccionados),
        acciones: Array.from(this.accionesSeleccionadas),
      })
      .subscribe({
        next: (r) => {
          this.modulosSeleccionados = new Set(r.modulos);
          this.accionesSeleccionadas = new Set(r.acciones);
          this.guardandoPermisos.set(false);
          this.permisosOk.set(true);
          setTimeout(() => this.permisosOk.set(false), 2500);
        },
        error: (err) => {
          this.guardandoPermisos.set(false);
          this.error.set(err?.error?.detail ?? 'No se pudieron guardar los permisos');
        },
      });
  }

  desactivar(usuario: Usuario): void {
    if (!confirm(`¿Desactivar a ${usuario.nombre}?`)) return;
    this.usuarioService.desactivar(usuario.id).subscribe(() => this.cargarUsuarios());
  }

  activar(usuario: Usuario): void {
    if (!confirm(`¿Reactivar a ${usuario.nombre}?`)) return;
    this.usuarioService.activar(usuario.id).subscribe(() => this.cargarUsuarios());
  }

  iniciales(nombre: string): string {
    return nombre
      .split(' ')
      .slice(0, 2)
      .map((p) => p.charAt(0).toUpperCase())
      .join('');
  }
}