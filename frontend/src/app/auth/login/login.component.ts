import { CommonModule } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { AuthService } from '../../core/services/auth.service';
import { NAVIDAD_ACTIVA } from '../../core/config/navidad.config';
import { NavidadOverlayComponent } from '../../shared/navidad/navidad-overlay.component';
@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule, FormsModule, NavidadOverlayComponent],
  templateUrl: './login.component.html',
  styleUrl: './login.component.css',
})
export class LoginComponent {
  correo = '';
  password = '';
  cargando = signal(false);
  error = signal<string | null>(null);
  mostrarPassword = signal(false);
  navidadVisible = signal(false);

  constructor(private auth: AuthService, private router: Router) {}

  toggleMostrarPassword(): void {
    this.mostrarPassword.update((v) => !v);
  }


    irAlDashboard(): void {
    this.router.navigate(['/dashboard']);
  }

  submit(): void {
    if (!this.correo || !this.password) {
      this.error.set('Ingresa tu correo y contraseña');
      return;
    }
    this.cargando.set(true);
    this.error.set(null);

    this.auth.login(this.correo, this.password).subscribe({
      next: () => {
        this.cargando.set(false);
        if (NAVIDAD_ACTIVA) {
          this.navidadVisible.set(true); // el overlay navega al terminar
        } else {
          this.irAlDashboard();
        }
      },
      error: () => {
        this.cargando.set(false);
        this.error.set('Correo o contraseña incorrectos');
      },
    });
  }
}