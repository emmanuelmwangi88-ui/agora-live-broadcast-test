import { defineConfig } from "vite";
// The Agora Web SDK only runs on HTTPS or http://localhost, so bind to localhost.
export default defineConfig({ server: { host: "localhost", port: 5173, strictPort: true } });
