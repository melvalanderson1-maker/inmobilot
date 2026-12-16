import { Routes } from '@angular/router';

import { authGuard } from './core/guards/auth.guard';
import { moduloGuard } from './core/guards/modulo.guard';
import { homeRedirectGuard } from './core/guards/home-redirect.guard';


import { cambiosSinGuardarGuard } from './core/guards/cambios-sin-guardar.guard';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./public/catalogo/catalogo.component').then((c) => c.CatalogoComponent),
  },

  {
    path: 'catalogo/:empresaSlug/:proyectoSlug',
    loadComponent: () =>
      import('./public/catalogo/catalogo.component').then((c) => c.CatalogoComponent),
  },

  {
    path: 'login',
    loadComponent: () => import('./auth/login/login.component').then((c) => c.LoginComponent),
  },

  {
    path: 'dashboard',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./dashboard/shell/shell.component').then((c) => c.ShellComponent),
    children: [
      { path: '', canActivate: [homeRedirectGuard], redirectTo: 'lotes', pathMatch: 'full' },
      {
        path: 'proyectos',
        canActivate: [moduloGuard('proyectos')],
        loadComponent: () =>
          import('./dashboard/proyectos/proyectos-list.component').then((c) => c.ProyectosListComponent),
      },
      {
        path: 'lotes',
        canActivate: [moduloGuard('lotes')],
        loadComponent: () =>
          import('./dashboard/lotes/lotes-list.component').then((c) => c.LotesListComponent),
      },
      {
        path: 'leads',
        canActivate: [moduloGuard('leads')],
        loadComponent: () =>
          import('./dashboard/leads/leads-list.component').then((c) => c.LeadsListComponent),
      },
      {
        path: 'usuarios',
        canActivate: [moduloGuard('usuarios')],
        loadComponent: () =>
          import('./dashboard/usuarios/usuarios-list.component').then((c) => c.UsuariosListComponent),
      },
      {
        path: 'contratos',
        canActivate: [moduloGuard('contratos')],
        loadComponent: () =>
          import('./dashboard/contratos/contratos-list.component').then((c) => c.ContratosListComponent),
      },
      {
        path: 'separaciones/:id/iniciar-venta',
        canActivate: [moduloGuard('contratos')],
        canDeactivate: [cambiosSinGuardarGuard],
        loadComponent: () =>
          import('./dashboard/ventas/venta-form.component').then((c) => c.VentaFormComponent),
      },
      {
        path: 'ventas/nueva',
        canActivate: [moduloGuard('contratos')],
        canDeactivate: [cambiosSinGuardarGuard],
        loadComponent: () =>
          import('./dashboard/ventas/venta-form.component').then((c) => c.VentaFormComponent),
      },
      {
        path: 'contratos/venta/:id',
        canActivate: [moduloGuard('contratos')],
        loadComponent: () =>
          import('./dashboard/ventas/venta-detalle.component').then((c) => c.VentaDetalleComponent),
      },
      { path: 'ventas/:id', redirectTo: 'contratos/venta/:id' },
      {
        path: 'cobranza',
        canActivate: [moduloGuard('cobranza')],
        loadComponent: () =>
          import('./dashboard/cobranza/cobranza-list.component').then((c) => c.CobranzaListComponent),
      },
      {
        path: 'pagos',
        canActivate: [moduloGuard('pagos')],
        loadComponent: () =>
          import('./dashboard/pagos/pagos-list.component').then((c) => c.PagosListComponent),
      },
      {
        path: 'auditoria',
        canActivate: [moduloGuard('auditoria')],
        loadComponent: () =>
          import('./dashboard/auditoria/auditoria-list.component').then((c) => c.AuditoriaListComponent),
      },
      {
        path: 'separaciones',
        canActivate: [moduloGuard('separaciones')],
        loadComponent: () =>
          import('./dashboard/separaciones/separaciones-list.component').then((c) => c.SeparacionesListComponent),
      },
      {
        path: 'separaciones/nueva',
        canActivate: [moduloGuard('separaciones')],
        canDeactivate: [cambiosSinGuardarGuard],
        loadComponent: () =>
          import('./dashboard/separaciones/separacion-form.component').then((c) => c.SeparacionFormComponent),
      },
      {
        path: 'separaciones/proformas',
        canActivate: [moduloGuard('separaciones')],
        loadComponent: () =>
          import('./dashboard/proforma-rapida/proforma-rapida.component').then((c) => c.ProformaRapidaComponent),
      },
      {
        path: 'separaciones/:id',
        canActivate: [moduloGuard('separaciones')],
        loadComponent: () =>
          import('./dashboard/separaciones/separacion-detalle.component').then((c) => c.SeparacionDetalleComponent),
      },
      {
        path: 'clientes',
        canActivate: [moduloGuard('clientes')],
        loadComponent: () =>
          import('./dashboard/clientes/clientes-list.component').then((c) => c.ClientesListComponent),
      },
      {
        path: 'clientes/nuevo',
        canActivate: [moduloGuard('clientes')],
        loadComponent: () =>
          import('./dashboard/clientes/cliente-form.component').then((c) => c.ClienteFormComponent),
      },
      {
        path: 'clientes/:id/editar',
        canActivate: [moduloGuard('clientes')],
        loadComponent: () =>
          import('./dashboard/clientes/cliente-form.component').then((c) => c.ClienteFormComponent),
      },
      {
        path: 'clientes/:id',
        canActivate: [moduloGuard('clientes')],
        loadComponent: () =>
          import('./dashboard/clientes/cliente-detalle.component').then((c) => c.ClienteDetalleComponent),
      },

      {
        path: 'reportes',
        canActivate: [moduloGuard('reportes')],
        loadComponent: () =>
          import('./dashboard/reportes/reportes.component').then((c) => c.ReportesComponent),
      },
      {
        path: 'configuracion/empresa',
        loadComponent: () =>
          import('./dashboard/configuracion/empresa-config.component').then((c) => c.EmpresaConfigComponent),
      },
      // Pendiente: pagos, documentos (ver README)
    ],
  },

  { path: '**', redirectTo: '' },
];
