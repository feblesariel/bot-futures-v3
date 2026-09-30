# Instalación

1. Instale Node.js 20+ y MySQL 8+ y deje MySQL ejecutándose.
2. Abra una terminal en la raíz del proyecto y ejecute `npm run setup`.
3. Responda usuario/contraseña administrativa MySQL sólo si aún no existe una conexión de aplicación válida. El asistente crea una base y cuenta técnica con contraseña generada. Después pida usuario/contraseña de login de la aplicación.
4. Ejecute `npm start` y abra `http://localhost:3003` o el `PORT` mostrado.

Setup genera `backend/.env`, `APP_MASTER_KEY` (32 bytes base64) y `SESSION_SECRET`, instala backend/frontend, migra sin borrar datos, crea el único usuario de login, compila `frontend/dist` y ejecuta doctor. No regenera secretos existentes. **No cambie APP_MASTER_KEY** después de guardar claves Binance/Telegram: se perdería la capacidad de descifrarlas.

V3 usa por defecto base `trading_v3` y cuenta técnica `trading_v3_user`; no reutiliza la base V2. Si la conexión técnica ya funciona, setup no solicita la contraseña MySQL root de nuevo. `npm run migrate`, `npm run build` y `npm run doctor` también funcionan por separado.

Para desarrollo, `npm --prefix frontend run dev` inicia Vite en `http://localhost:5174` mientras `npm start` sirve backend. Para uso normal, basta una terminal con `npm start`; Express sirve la build de React.

Si MySQL no responde, `npm run doctor` indica el punto de fallo. La alternativa manual es crear base/usuario/grants de `backend/.env` y luego ejecutar `npm run migrate` y `npm run build`; no use `sequelize.sync({force:true})`.

---

[Volver al índice](../README.md)
