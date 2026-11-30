# Uso en red local o detrás de un proxy HTTPS

Esta guía solo describe la configuración. No abre puertos ni publica el servicio.

## Variables

- `APP_PUBLIC_URL`: origen con el que los usuarios abren el panel, sin ruta. Ejemplo: `https://seguimiento.ejemplo.local`. Se usa en los enlaces de los correos.
- `APP_ORIGINS`: lista de orígenes permitidos para peticiones con sesión. Debe incluir el valor de `APP_PUBLIC_URL`.
- Cookies seguras: se activan automáticamente cuando `APP_PUBLIC_URL` usa `https`, aunque `APP_ORIGINS` incluya un origen de loopback para desarrollo. Los orígenes `http` solo se aceptan para loopback explícito.

## Proxy inverso

1. Ejecutar el servicio compilado (`npm start`) escuchando en `127.0.0.1:3100`.
2. Configurar el proxy (por ejemplo Caddy o nginx) para terminar TLS y reenviar a `http://127.0.0.1:3100`, conservando las cabeceras `Host` y `X-Forwarded-Proto`.
3. Definir `APP_PUBLIC_URL=https://<nombre>` y añadir ese origen a `APP_ORIGINS` en el `.env` privado.
4. Reiniciar el servicio y comprobar `/api/v1/health` a través del proxy.

En red local sin HTTPS, las cookies de sesión viajan sin cifrar; no se recomienda fuera de una máquina de desarrollo.

## Mis tareas

Para que un integrante vea su vista «Mis tareas» en Planificación, el gestor lo vincula con su integrante de Trello en Configuración → Equipo. Los usuarios de consulta solo leen datos.
