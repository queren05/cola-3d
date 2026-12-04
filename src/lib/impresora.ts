/** página de la impresora en el servidor de casa (solo llega por Tailscale) */
export const IMPRESORA_URL = "http://100.99.241.98:8791";

export function enlaceImpresora(url: string, nombre: string, pedido: string): string {
  const h = new URLSearchParams({ importar: url, nombre, pedido });
  return `${IMPRESORA_URL}/#${h.toString()}`;
}
