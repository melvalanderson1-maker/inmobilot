import { Injectable, computed, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { Observable, tap } from 'rxjs';

import { ConfigService } from './config.service';
import { TokenResponse, UsuarioMe } from '../models';

const TOKEN_KEY = 'inmobilot_token';
const USER_KEY = 'inmobilot_user';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private tokenSignal = signal<string | null>(localStorage.getItem(TOKEN_KEY));
  private usuarioSignal = signal<UsuarioMe | null>(this.readStoredUser());

  readonly token = computed(() => this.tokenSignal());
  readonly usuario = computed(() => this.usuarioSignal());
  readonly estaLogueado = computed(() => !!this.tokenSignal());

  readonly modulosClaves = computed(
    () => new Set(this.usuarioSignal()?.modulos.map((m) => m.clave) ?? [])
  );

  constructor(private http: HttpClient, private router: Router, private cfg: ConfigService) {
    if (this.tokenSignal()) this.refrescar();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.tokenSignal()) this.refrescar();
    });
  }

  private readStoredUser(): UsuarioMe | null {  
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as UsuarioMe) : null;
  }

  login(correo: string, password: string): Observable<TokenResponse> {
    return this.http
      .post<TokenResponse>(`${this.cfg.apiUrl()}/auth/login-json`, { correo, password })
      .pipe(
        tap((res) => {
          localStorage.setItem(TOKEN_KEY, res.access_token);
          localStorage.setItem(USER_KEY, JSON.stringify(res.usuario));
          this.tokenSignal.set(res.access_token);
          this.usuarioSignal.set(res.usuario);
          this.refrescar();   // <-- línea nueva
        })
      );
  }

  logout(): void {
    // Borra la cookie de archivos (si falla, no pasa nada: igual vence sola)
    this.http
      .delete(`${this.cfg.apiUrl()}/auth/sesion-archivos`, { withCredentials: true })
      .subscribe({ error: () => {} });
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    this.tokenSignal.set(null);
    this.usuarioSignal.set(null);
    this.router.navigate(['/login']);
  }

  puede(accion: string): boolean {
    const u = this.usuarioSignal();
    if (!u) return false;
    if (u.rol.clave === 'admin') return true;
    return (u.acciones ?? []).includes(accion);
  }

  /** Vuelve a pedir módulos y acciones (por si el administrador cambió los permisos). */
  refrescar(): void {
    // withCredentials: permite que el navegador guarde la cookie de archivos que entrega /auth/me
    this.http.get<UsuarioMe>(`${this.cfg.apiUrl()}/auth/me`, { withCredentials: true }).subscribe({
      next: (u) => {
        localStorage.setItem(USER_KEY, JSON.stringify(u));
        this.usuarioSignal.set(u);
      },
      error: () => {},
    });
  }

  tieneModulo(clave: string): boolean {
    if (this.usuarioSignal()?.rol.clave === 'admin') return true;
    return this.modulosClaves().has(clave);
  }

  private readonly ORDEN_MODULOS = [
    'lotes', 'proyectos', 'separaciones', 'clientes', 'contratos', 'leads', 'usuarios',
  ];

  primerModuloDisponible(): string | null {
    if (this.usuarioSignal()?.rol.clave === 'admin') return 'lotes';
    const claves = this.modulosClaves();
    return this.ORDEN_MODULOS.find((c) => claves.has(c)) ?? null;
  }
}
