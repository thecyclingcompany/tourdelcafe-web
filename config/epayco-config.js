/**
 * CONFIGURACIÓN OFICIAL DE EPAYCO CHECKOUT (COLOMBIA) - MODO PRODUCCIÓN
 * Tienda Oficial Mítico Coffee & Tour del Café
 *
 * Seguridad:
 * - Solo se expone la llave pública (`publicKey`) en el frontend.
 * - Las llaves privadas (`P_KEY` / `PRIVATE_KEY`) deben gestionarse únicamente en variables de entorno del servidor.
 */
window.EPAYCO_TEST = false;

window.EPAYCO_CONFIG = {
  // Llave Pública Oficial de Producción (ePayco)
  publicKey: '13eb3817ffe672d7b10376797e57a082',
  test: false, // Modo Producción Activado (Transacciones reales)

  // Parámetros de cobro
  currency: 'COP',
  country: 'CO',
  lang: 'es',

  // Configuración de Envíos Nacionales (Colombia)
  freeShippingThreshold: 120000,                  // Envío gratis a partir de $120.000 COP
  standardShippingCost: 12000,                    // Tarifa estándar nacional: $12.000 COP

  // URLs de retorno y webhooks en producción
  get responseUrl() {
    const base = (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin.startsWith('http'))
      ? window.location.origin
      : 'https://tourdelcafe.org';
    return base + '/checkout/resultado.html';
  },
  get confirmationUrl() {
    const base = (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin.startsWith('http'))
      ? window.location.origin
      : 'https://tourdelcafe.org';
    return base + '/api/epayco/confirmacion';
  },

  // Teléfono de soporte o pedidos alternativos por WhatsApp
  supportWhatsApp: '573103297299'
};
