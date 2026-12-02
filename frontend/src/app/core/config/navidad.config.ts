// Interruptor de la animación navideña.
// Se apaga sola después del 6 de enero de 2027.
// Para apagarla antes: cambia todo por  export const NAVIDAD_ACTIVA = false;
export const NAVIDAD_ACTIVA = new Date() < new Date(2027, 0, 6);

// Cuánto dura la animación antes de entrar al dashboard (ms)
export const NAVIDAD_DURACION_MS = 7000;