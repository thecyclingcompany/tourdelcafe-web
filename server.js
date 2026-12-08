const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const querystring = require('querystring');
const crypto = require('crypto');
const zlib = require('zlib');
const inventoryService = require('./inventory-service');
const registrationService = require('./registration-service');
const couponService = require('./coupon-service');
const emailService = require('./email-service');
const eventsConfig = require('./config/events-config');

let supabaseClient = null;
try {
  supabaseClient = require('./supabase-client');
} catch (e) {
  console.warn('[Server] No se pudo cargar supabase-client:', e.message);
}
const nodemailer = require('nodemailer');

// Configuración SMTP Hostinger
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.hostinger.com',
  port: parseInt(process.env.SMTP_PORT || '465'),
  secure: true,
  auth: {
    user: process.env.SMTP_USER || 'info@tourdelcafe.org',
    pass: process.env.SMTP_PASS // Recuerda configurarlo en tu .env o Hostinger
  }
});


const port = process.env.PORT || 8080;
const root = __dirname;

// Credenciales administrativas seguras (variables de entorno en Hostinger o fallback)
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'mitico_admin_2027';
const ADMIN_SECRET = process.env.ADMIN_KEY || 'mitico_admin_2027';

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

// Caché en memoria y compresión gzip para recursos estáticos (evita saturación de I/O y errores 503)
const staticCache = new Map();
const MAX_STATIC_CACHE_BYTES = 2 * 1024 * 1024; // 2 MB por archivo
const STATIC_STAT_TTL_MS = 10000; // Revalidación ligera cada 10s
const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json', '.svg', '.csv', '.txt']);

let cached404Html = null;
function get404Html() {
  if (!cached404Html) {
    try {
      cached404Html = fs.readFileSync(path.join(root, '404.html'));
    } catch (_) {
      cached404Html = Buffer.from('<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>404 - Not Found</title></head><body><h1>404 - Página no encontrada</h1><p><a href="/">Volver al inicio</a></p></body></html>');
    }
  }
  return cached404Html;
}

function getCacheControlForExt(ext) {
  if (ext === '.js' || ext === '.css') {
    return 'public, max-age=3600, stale-while-revalidate=86400';
  }
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.gif' || ext === '.svg' || ext === '.ico' || ext === '.pdf' || ext === '.mp4') {
    return 'public, max-age=604800';
  }
  if (ext === '.html') {
    return 'public, max-age=300, must-revalidate';
  }
  if (ext === '.txt' || ext === '.xml') {
    return 'public, max-age=86400';
  }
  return 'public, max-age=3600';
}

async function resolveStaticFile(candidatePath) {
  try {
    const stats = await fs.promises.stat(candidatePath);
    if (stats.isFile()) return { filePath: candidatePath, stats };
  } catch (_) {}

  if (!candidatePath.endsWith('.html')) {
    try {
      const htmlPath = candidatePath + '.html';
      const stats = await fs.promises.stat(htmlPath);
      if (stats.isFile()) return { filePath: htmlPath, stats };
    } catch (_) {}
  }
  return null;
}

function gzipAsync(buffer) {
  return new Promise((resolve, reject) => {
    zlib.gzip(buffer, { level: 6 }, (err, compressed) => {
      if (err) reject(err);
      else resolve(compressed);
    });
  });
}

/**
 * Helper para responder en formato JSON con headers CORS
 */
function sendJson(res, statusCode, data, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-admin-key, Authorization',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

/**
 * Helper para leer y parsear el body de peticiones POST
 */
function parseRequestBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk.toString(); });
    req.on('end', () => {
      if (!raw) return resolve({});
      const contentType = req.headers['content-type'] || '';
      if (contentType.includes('application/json')) {
        try {
          return resolve(JSON.parse(raw));
        } catch (e) {
          return resolve({});
        }
      } else if (contentType.includes('application/x-www-form-urlencoded')) {
        try {
          return resolve(querystring.parse(raw));
        } catch (e) {
          return resolve({});
        }
      } else {
        try {
          return resolve(JSON.parse(raw));
        } catch (e) {
          return resolve(querystring.parse(raw));
        }
      }
    });
  });
}

/**
 * Generador de tokens de sesión firmados criptográficamente (HMAC SHA-256)
 */
function createSessionToken(username) {
  const payload = JSON.stringify({
    u: username,
    exp: Date.now() + (24 * 60 * 60 * 1000) // 24 horas de vigencia
  });
  const b64 = Buffer.from(payload).toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_SECRET).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

/**
 * Valida la firma y expiración del token de sesión
 */
function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', ADMIN_SECRET).update(b64).digest('base64url');
  if (sig !== expectedSig) return null;
  try {
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (Date.now() > payload.exp) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

/**
 * Helper para extraer cookies del header
 */
function getCookie(req, name) {
  const cookieHeader = req.headers['cookie'];
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp('(^|;\\s*)(' + name + ')=([^;]*)'));
  return match ? decodeURIComponent(match[3]) : null;
}

/**
 * Valida autenticación administrativa en múltiples capas (Cookie, Bearer, x-admin-key, Query)
 */
function checkAdminAuth(req, parsedUrl) {
  // 1. Cookie HttpOnly de sesión
  const cookieToken = getCookie(req, 'admin_session_token');
  if (cookieToken && verifySessionToken(cookieToken)) {
    return true;
  }

  // 2. Header Authorization Bearer
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (token === ADMIN_SECRET || verifySessionToken(token)) {
      return true;
    }
  }

  // 3. Header x-admin-key
  const headerKey = req.headers['x-admin-key'];
  if (headerKey && (headerKey === ADMIN_SECRET || verifySessionToken(headerKey))) {
    return true;
  }

  // 4. Query param key (para exportaciones directas o webhooks seguros)
  const queryKey = parsedUrl.query ? querystring.parse(parsedUrl.query).key : null;
  if (queryKey && (queryKey === ADMIN_SECRET || verifySessionToken(queryKey))) {
    return true;
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url);
  const cleanUrl = parsedUrl.pathname || '/';
  let decodedUrl;
  try {
    decodedUrl = decodeURIComponent(cleanUrl);
  } catch (_) {
    decodedUrl = cleanUrl;
  }
  const lowerPath = decodedUrl.toLowerCase();

  // Enlace corto compartible para el Brochure Oficial de Genesis Coffee Rides 2027
  if (lowerPath === '/genesis-brochure' || lowerPath === '/genesis-brochure/') {
    res.writeHead(302, {
      'Location': '/assets/genesis%20coffee%20rides%20-%20tour%20del%20cafe%202027.pdf',
      'Cache-Control': 'public, max-age=3600'
    });
    return res.end();
  }

  // Enlace directo compartible para la modal "Reserva Espacio Roaster's Lounge TDC"
  if (lowerPath === '/roasters-lounge' || lowerPath === '/roasters-lounge/') {
    res.writeHead(302, {
      'Location': '/?modal=roasters-lounge#modal-b2b-roasters',
      'Cache-Control': 'no-cache'
    });
    return res.end();
  }

  // Fast-fail de seguridad para escaneos de bots comunes (.php, wp-admin, xmlrpc, .env, git, etc.)
  // Responde de forma instantánea (<1ms) con 404 Not Found y cabeceras de caché para que el proxy/edge no sature Node.js
  if (
    lowerPath.endsWith('.php') ||
    lowerPath.includes('.php') ||
    lowerPath.includes('/wp-') ||
    lowerPath.includes('wp-admin') ||
    lowerPath.includes('wp-login') ||
    lowerPath.includes('wp-content') ||
    lowerPath.includes('wp-includes') ||
    lowerPath.includes('xmlrpc') ||
    lowerPath.includes('/.env') ||
    lowerPath.includes('/.git') ||
    lowerPath.includes('phpmyadmin')
  ) {
    res.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end('Not Found');
    return;
  }

  // Manejo de preflight CORS (OPTIONS)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, x-admin-key, Authorization'
    });
    res.end();
    return;
  }

  // ==========================================
  // CAPA API: CONTROL DE INVENTARIO Y EPAYCO
  // ==========================================

  // 1. GET /api/inventory/public: Disponibilidad pública para la tienda en vivo
  if (req.method === 'GET' && decodedUrl === '/api/inventory/public') {
    try {
      const publicStock = inventoryService.getPublicStock();
      return sendJson(res, 200, { success: true, ...publicStock });
    } catch (err) {
      console.error('[API] Error en /api/inventory/public:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // 2. POST /api/inventory/validate-cart: Validación pre-checkout de items
  if (req.method === 'POST' && decodedUrl === '/api/inventory/validate-cart') {
    try {
      const body = await parseRequestBody(req);
      const items = Array.isArray(body.items) ? body.items : (Array.isArray(body) ? body : []);
      const validation = inventoryService.validateCartStock(items);
      return sendJson(res, 200, { success: true, ...validation });
    } catch (err) {
      console.error('[API] Error en /api/inventory/validate-cart:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // 3. POST /api/orders/prepare: Guarda orden pendiente con items antes de invocar ePayco
  if (req.method === 'POST' && decodedUrl === '/api/orders/prepare') {
    try {
      const body = await parseRequestBody(req);
      const { invoiceNumber, items, customer } = body;
      if (!invoiceNumber || !items) {
        return sendJson(res, 400, { success: false, error: 'invoiceNumber e items requeridos' });
      }

      inventoryService.savePendingOrder(invoiceNumber, { items, customer });
      return sendJson(res, 200, { success: true, message: 'Orden pendiente registrada', invoiceNumber });
    } catch (err) {
      console.error('[API] Error en /api/orders/prepare:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // ==========================================
  // CAPA API: INSCRIPCIONES TOUR DEL CAFÉ
  // ==========================================

  // A. GET /api/inscripciones/etapas: Obtiene etapa tarifaria activa (Hora Colombia)
  if (req.method === 'GET' && decodedUrl === '/api/inscripciones/etapas') {
    try {
      const stageData = registrationService.getCurrentPricingStage();
      return sendJson(res, 200, { success: true, ...stageData });
    } catch (err) {
      console.error('[API] Error en /api/inscripciones/etapas:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // B. POST /api/inscripciones/preparar: Valida datos y registra orden pendiente antes de ePayco (con soporte de cupones)
  if (req.method === 'POST' && decodedUrl === '/api/inscripciones/preparar') {
    try {
      const body = await parseRequestBody(req);
      const { route, categoryId, categoryName, teamName, participants, payerEmail, payerPhone, couponCode } = body;

      // 1. Validación matemática y de reglas
      const validation = registrationService.validateRegistrationRules(route, categoryId, participants, teamName);
      if (!validation.valid) {
        return sendJson(res, 400, { success: false, errors: validation.errors });
      }

      // 2. Determinar etapa activa y valor total
      const stageInfo = registrationService.getCurrentPricingStage();
      const isArrierosEdition = body.genesisEdition === 'arrieros' || (categoryId && String(categoryId).includes('arrieros'));
      const priceKey = isArrierosEdition
        ? (route === 'vip' ? 'arrieros_vip' : 'arrieros_standard')
        : (route === 'vip' ? 'origen_vip' : (route === 'standard' ? 'origen_standard' : route));
      const defaultPrice = route === 'vip' ? (isArrierosEdition ? 550000 : 750000) : (route === 'standard' ? 180000 : 490000);
      const unitPrice = (stageInfo.current.prices && (stageInfo.current.prices[priceKey] || stageInfo.current.prices[route])) || defaultPrice;
      const jerseyPrice = Number(body.jerseyPrice) || 0;
      const hasJersey = Boolean(body.hasJersey || body.includeJersey || route === 'vip');
      const baseTotal = (unitPrice * participants.length) + (hasJersey && jerseyPrice > 0 ? jerseyPrice : 0);
      let finalTotal = baseTotal;
      let appliedCoupon = null;

      // Validación opcional de cupón
      if (couponCode) {
        const couponCheck = couponService.validateCoupon(couponCode, baseTotal);
        if (couponCheck.valid) {
          appliedCoupon = couponCheck;
          finalTotal = couponCheck.finalAmount;
        } else {
          return sendJson(res, 400, { success: false, error: couponCheck.error });
        }
      }

      // 3. Sanitizar y desagregar nombres/apellidos por participante
      const sanitizedParticipants = (participants || []).map(p => {
        const nombres = (p.nombres || '').trim();
        const apellidos = (p.apellidos || '').trim();
        const fullName = (p.fullName || `${nombres} ${apellidos}`).trim();
        return {
          ...p,
          nombres: nombres || (fullName ? fullName.split(/\s+/).slice(0, -1).join(' ') : ''),
          apellidos: apellidos || (fullName ? fullName.split(/\s+/).slice(-1).join(' ') : ''),
          fullName,
          hasJersey,
          jerseySize: p.jerseySize || (hasJersey ? 'Seleccionada' : 'No incluido')
        };
      });

      // 4. Generar número de factura único para inscripciones
      const randomSuffix = Math.random().toString(36).substring(2, 6).toUpperCase();
      const invoiceNumber = `TDC-INS-${Date.now().toString(36).toUpperCase()}-${randomSuffix}`;
      const eventName = (body.event === 'genesis-coffee-ride' || body.event === 'coffee-ride' || ['standard', 'vip'].includes(route))
        ? 'coffee-ride'
        : (body.event === 'junior' ? 'junior' : 'gran-fondo');

      // 5. Guardar orden pendiente
      const resolvedPendingMeta = eventsConfig.resolveEventExperience({
        eventSlug: body.eventSlug,
        edition: body.genesisEdition,
        event: body.event,
        tituloEvento: body.eventTitle,
        route,
        categoryId,
        categoryName,
        lugar: body.lugar,
        textoRegion: body.textoRegion
      });

      const savedPending = registrationService.savePendingRegistration(invoiceNumber, {
        event: eventName,
        eventSlug: resolvedPendingMeta.eventSlug,
        genesisEdition: resolvedPendingMeta.edition,
        eventTitle: resolvedPendingMeta.tituloEvento,
        lugar: resolvedPendingMeta.lugar,
        textoRegion: resolvedPendingMeta.textoRegion,
        route,
        categoryId,
        categoryName: resolvedPendingMeta.experiencia,
        teamName: teamName ? String(teamName).trim() : null,
        stage: stageInfo.current.id,
        stageName: stageInfo.current.name,
        unitPrice,
        hasJersey,
        jerseyPrice,
        baseAmount: baseTotal,
        discountPercent: appliedCoupon ? appliedCoupon.discountPercent : 0,
        discountAmount: appliedCoupon ? appliedCoupon.discountAmount : 0,
        couponCode: appliedCoupon ? appliedCoupon.code : null,
        totalAmount: finalTotal,
        participants: sanitizedParticipants,
        payerEmail: payerEmail || sanitizedParticipants[0].email,
        payerPhone: payerPhone || sanitizedParticipants[0].phone
      });

      return sendJson(res, 200, {
        success: true,
        invoiceNumber,
        unitPrice,
        baseAmount: baseTotal,
        discountPercent: appliedCoupon ? appliedCoupon.discountPercent : 0,
        discountAmount: appliedCoupon ? appliedCoupon.discountAmount : 0,
        couponCode: appliedCoupon ? appliedCoupon.code : null,
        totalAmount: finalTotal,
        isCourtesy: finalTotal === 0,
        stage: stageInfo.current,
        message: 'Orden de inscripción pendiente registrada correctamente'
      });
    } catch (err) {
      console.error('[API] Error en /api/inscripciones/preparar:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // B2. POST /api/inscripciones/completar-cortesia: Confirmación directa para cortesías 100% (sin ePayco)
  if (req.method === 'POST' && decodedUrl === '/api/inscripciones/completar-cortesia') {
    try {
      const body = await parseRequestBody(req);
      const { invoiceNumber, couponCode, route, categoryId, categoryName, teamName, participants, payerEmail, payerPhone } = body;

      if (!couponCode) {
        return sendJson(res, 400, { success: false, error: 'Código de cupón de cortesía requerido.' });
      }

      const coupon = couponService.getCoupon(couponCode);
      if (!coupon || !coupon.active || coupon.discountPercent !== 100) {
        return sendJson(res, 400, { success: false, error: 'El cupón no es válido para cortesía del 100%.' });
      }

      let targetInvoice = invoiceNumber;

      // Caso 1: Orden pendiente preexistente
      if (targetInvoice && registrationService.getPendingRegistration(targetInvoice)) {
        const result = registrationService.processCourtesyRegistration(targetInvoice, coupon.code);
        return sendJson(res, 200, { success: true, ...result });
      }

      // Caso 2: Registro directo
      if (!route || !categoryId || !participants || !participants.length) {
        return sendJson(res, 400, { success: false, error: 'Datos de participantes incompletos para cortesía.' });
      }

      const validation = registrationService.validateRegistrationRules(route, categoryId, participants, teamName);
      if (!validation.valid) {
        return sendJson(res, 400, { success: false, errors: validation.errors });
      }

      const stageInfo = registrationService.getCurrentPricingStage();
      const isArrierosEdition = body.genesisEdition === 'arrieros' || (categoryId && String(categoryId).includes('arrieros'));
      const priceKey = isArrierosEdition
        ? (route === 'vip' ? 'arrieros_vip' : 'arrieros_standard')
        : (route === 'vip' ? 'origen_vip' : (route === 'standard' ? 'origen_standard' : route));
      const defaultPrice = route === 'vip' ? (isArrierosEdition ? 550000 : 750000) : (route === 'standard' ? 180000 : 490000);
      const unitPrice = (stageInfo.current.prices && (stageInfo.current.prices[priceKey] || stageInfo.current.prices[route])) || defaultPrice;
      const baseTotal = unitPrice * participants.length;
      const randomSuffix = Math.random().toString(36).substring(2, 6).toUpperCase();
      targetInvoice = `TDC-INS-COR-${Date.now().toString(36).toUpperCase()}-${randomSuffix}`;

      const sanitizedParticipants = (participants || []).map(p => {
        const nombres = (p.nombres || '').trim();
        const apellidos = (p.apellidos || '').trim();
        const fullName = (p.fullName || `${nombres} ${apellidos}`).trim();
        return {
          ...p,
          nombres: nombres || (fullName ? fullName.split(/\s+/).slice(0, -1).join(' ') : ''),
          apellidos: apellidos || (fullName ? fullName.split(/\s+/).slice(-1).join(' ') : ''),
          fullName
        };
      });

      const eventName = (body.event === 'genesis-coffee-ride' || body.event === 'coffee-ride' || ['standard', 'vip'].includes(route))
        ? 'coffee-ride'
        : (body.event === 'junior' ? 'junior' : 'gran-fondo');

      const resolvedCourtesyMeta = eventsConfig.resolveEventExperience({
        eventSlug: body.eventSlug,
        edition: body.genesisEdition,
        event: body.event,
        tituloEvento: body.eventTitle,
        route,
        categoryId,
        categoryName,
        lugar: body.lugar,
        textoRegion: body.textoRegion
      });

      registrationService.savePendingRegistration(targetInvoice, {
        event: eventName,
        eventSlug: resolvedCourtesyMeta.eventSlug,
        genesisEdition: resolvedCourtesyMeta.edition,
        eventTitle: resolvedCourtesyMeta.tituloEvento,
        lugar: resolvedCourtesyMeta.lugar,
        textoRegion: resolvedCourtesyMeta.textoRegion,
        route,
        categoryId,
        categoryName: resolvedCourtesyMeta.experiencia,
        teamName: teamName ? String(teamName).trim() : null,
        stage: stageInfo.current.id,
        stageName: stageInfo.current.name,
        unitPrice,
        baseAmount: baseTotal,
        discountPercent: 100,
        discountAmount: baseTotal,
        couponCode: coupon.code,
        totalAmount: 0,
        participants: sanitizedParticipants,
        payerEmail: payerEmail || sanitizedParticipants[0].email,
        payerPhone: payerPhone || sanitizedParticipants[0].phone
      });

      const result = registrationService.processCourtesyRegistration(targetInvoice, coupon.code);
      return sendJson(res, 200, { success: true, ...result });
    } catch (err) {
      console.error('[API] Error en /api/inscripciones/completar-cortesia:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // B3. POST /api/coupons/validate: Validación pública de cupones para el checkout
  if (req.method === 'POST' && decodedUrl === '/api/coupons/validate') {
    try {
      const body = await parseRequestBody(req);
      const { code, totalAmount, event } = body;
      const result = couponService.validateCoupon(code, totalAmount, event);
      if (!result.valid) {
        return sendJson(res, 400, { success: false, error: result.error });
      }
      return sendJson(res, 200, { success: true, ...result });
    } catch (err) {
      console.error('[API] Error en /api/coupons/validate:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // C. GET /api/inscripciones/consultar: Consulta estado de inscripción y dorsales
  if (req.method === 'GET' && decodedUrl === '/api/inscripciones/consultar') {
    try {
      const query = parsedUrl.query ? querystring.parse(parsedUrl.query) : {};
      const refOrInvoice = query.ref || query.invoice;
      if (!refOrInvoice) {
        return sendJson(res, 400, { success: false, error: 'Parámetro ref o invoice requerido' });
      }

      const confirmed = registrationService.findRegistration(refOrInvoice);
      if (confirmed) {
        return sendJson(res, 200, { success: true, status: 'CONFIRMED', registration: confirmed });
      }

      const pending = registrationService.getPendingRegistration(refOrInvoice);
      if (pending) {
        return sendJson(res, 200, { success: true, status: 'PENDING', registration: pending });
      }

      return sendJson(res, 404, { success: false, error: 'Inscripción no encontrada' });
    } catch (err) {
      console.error('[API] Error en /api/inscripciones/consultar:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // F. POST /api/inscripciones/registrar-cupon-genesis: Sincroniza cupón único 20% generado por trigger de Supabase en tabla de cupones admin
  if (req.method === 'POST' && decodedUrl === '/api/inscripciones/registrar-cupon-genesis') {
    try {
      const body = await parseRequestBody(req);
      const code = (body.code || '').toString().trim().toUpperCase();
      if (!code || !code.startsWith('GENESIS-')) {
        return sendJson(res, 400, { success: false, error: 'Código de cupón Genesis inválido.' });
      }
      const registered = couponService.registerGenesisCouponIfMissing(code, {
        participantName: body.participantName || '',
        eventTitle: body.eventTitle || 'Genesis Coffee Ride',
        referenciaPago: body.referenciaPago || ''
      });
      console.log(`[API Cupón Genesis] Cupón 20% GF 2028 sincronizado en admin: ${code}`);
      return sendJson(res, 200, { success: true, coupon: registered });
    } catch (err) {
      console.error('[API] Error en /api/inscripciones/registrar-cupon-genesis:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // 4. POST/GET /api/epayco-webhook y /api/epayco/confirmacion: Webhook de confirmación ePayco
  if ((req.method === 'POST' || req.method === 'GET') && (decodedUrl === '/api/epayco-webhook' || decodedUrl === '/api/epayco/confirmacion')) {
    try {
      let body = {};
      if (req.method === 'POST') {
        body = await parseRequestBody(req);
      } else {
        body = parsedUrl.query ? querystring.parse(parsedUrl.query) : {};
      }
      console.log('[ePayco Webhook Received]', JSON.stringify(body, null, 2));

      // Extraer campos clave de ePayco
      const refPayco = (body.x_ref_payco || body.ref_payco || body.orderRef || body.x_id_factura || '').toString();
      const invoiceNumber = (body.x_id_invoice || body.x_invoice || body.invoice || '').toString();
      const codResponse = (body.x_cod_response || body.cod_response || '').toString();
      const transactionState = (body.x_transaction_state || body.transaction_state || '').toString().toLowerCase();

      // Verificar si la transacción fue Aprobada / Aceptada
      // ePayco: x_cod_response = 1 (Aceptada), 2 (Rechazada), 3 (Pendiente), 4 (Fallida)
      const isApproved = codResponse === '1' || ['aceptada', 'aprobada', 'approved', '1'].includes(transactionState);

      if (!isApproved) {
        console.log(`[ePayco Webhook] Transacción ${refPayco} estado no aprobado: "${transactionState}" (cod: ${codResponse}).`);
        const estadoNoAprobado = (codResponse === '3' || transactionState.includes('pend')) ? 'PENDIENTE' : 'RECHAZADA';
        const targetInvoice = invoiceNumber || (body.x_extra1 && String(body.x_extra1).startsWith('TDC-') ? body.x_extra1 : null);
        if (targetInvoice && supabaseClient && typeof supabaseClient.actualizarEstadoPago === 'function') {
          supabaseClient.actualizarEstadoPago(targetInvoice, estadoNoAprobado, refPayco, body.x_amount).catch(err => {
            console.warn('[Server Supabase] Error actualizando estado no aprobado:', err);
          });
        }
        return sendJson(res, 200, {
          status: 'ignored',
          message: `Transacción con estado "${transactionState || codResponse}".`,
          ref: refPayco
        });
      }

      // Parsear metadatos opcionales del checkout (extra1, extra2, extra3, description)
      let extraData = {};
      if (body.x_extra3) {
        try {
          extraData = typeof body.x_extra3 === 'string' ? JSON.parse(body.x_extra3) : body.x_extra3;
        } catch (e) {
          extraData = {};
        }
      }
      const extra1 = (body.x_extra1 || '').toString();
      const extra2 = (body.x_extra2 || '').toString();
      const description = (body.x_description || body.x_name || '').toString();

      // DISCRIMINACIÓN: ¿Es una orden de Inscripción o de Tienda?
      const pendingReg = invoiceNumber ? registrationService.getPendingRegistration(invoiceNumber) : null;
      const isRegistration = (invoiceNumber && invoiceNumber.startsWith('TDC-INS')) ||
        Boolean(pendingReg) ||
        (extraData && (extraData.type === 'registration' || extraData.event === 'genesis-coffee-ride')) ||
        extra1.toLowerCase().includes('genesis') ||
        description.toLowerCase().includes('genesis') ||
        description.toLowerCase().includes('gran fondo');

      if (isRegistration) {
        // Reconocer evento: ¿Genesis Coffee Ride o Tour del Café Gran Fondo?
        const isGenesis = (pendingReg && (
            pendingReg.event === 'coffee-ride' ||
            pendingReg.event === 'genesis-coffee-ride' ||
            ['standard', 'vip'].includes(pendingReg.route) ||
            (pendingReg.categoryId && pendingReg.categoryId.startsWith('genesis-')) ||
            (pendingReg.categoryName && pendingReg.categoryName.toLowerCase().includes('genesis'))
          )) ||
          (extraData && (extraData.event === 'genesis-coffee-ride' || ['standard', 'vip'].includes(extraData.genesisOption || extraData.route))) ||
          extra1.toLowerCase().includes('genesis') ||
          description.toLowerCase().includes('genesis');

        // Resolver evento, sede y modalidad exacta usando mapa centralizado
        const resolvedWebhookMeta = eventsConfig.resolveEventExperience({
          eventSlug: (pendingReg && pendingReg.eventSlug) || (extraData && extraData.eventSlug),
          edition: (pendingReg && pendingReg.genesisEdition) || (extraData && extraData.genesisEdition),
          evento: (pendingReg && pendingReg.eventTitle) || (extraData && extraData.evento) || description,
          categoria: (pendingReg && pendingReg.categoryName) || (extraData && extraData.categoria),
          categoryId: (pendingReg && pendingReg.categoryId) || (extraData && extraData.category),
          route: (pendingReg && pendingReg.route) || (extraData && (extraData.genesisOption || extraData.route)),
          lugar: (pendingReg && pendingReg.lugar) || (extraData && extraData.lugar),
          textoRegion: (pendingReg && pendingReg.textoRegion) || (extraData && extraData.textoRegion),
          modality: description
        });
        const modality = resolvedWebhookMeta.experiencia;

        // Capturar Nombre completo del participante
        let participantName = '';
        if (pendingReg && pendingReg.participants && pendingReg.participants[0]) {
          participantName = pendingReg.participants[0].fullName;
        } else if (body.x_customer_name || body.x_name) {
          const fn = (body.x_customer_name || body.x_name || '').trim();
          const ln = (body.x_customer_lastname || body.x_last_name || '').trim();
          participantName = `${fn} ${ln}`.trim();
        } else if (extra2 && extra2.includes('Titular:')) {
          const match = extra2.match(/Titular:\s*([^|]+)/i);
          if (match) participantName = match[1].trim();
        }
        if (!participantName) participantName = 'Participante';

        // Capturar Correo electrónico
        let participantEmail = '';
        if (pendingReg && pendingReg.participants && pendingReg.participants[0]) {
          participantEmail = pendingReg.participants[0].email;
        } else if (pendingReg && pendingReg.payerEmail) {
          participantEmail = pendingReg.payerEmail;
        } else if (body.x_customer_email || body.x_email) {
          participantEmail = (body.x_customer_email || body.x_email).trim();
        }

        // Trazabilidad estructurada de parámetros
        const eventName = isGenesis ? 'Genesis Coffee Ride' : 'Tour del Café Gran Fondo';
        console.log(`[ePayco Webhook ${eventName}] Procesando pago aprobado:`, {
          participantName,
          participantEmail,
          orderRef: refPayco,
          invoice: invoiceNumber,
          modality: isGenesis ? modality : undefined
        });

        // Procesar inscripción con dorsales y envío de correo en registrationService
        const regResult = registrationService.processPaidRegistration(invoiceNumber, refPayco, {
          date: body.x_transaction_date,
          franchise: body.x_franchise || body.x_bank_name
        });

        // Si no existía orden pendiente pero recibimos un pago válido para Genesis por ePayco,
        // actualizar Supabase a APROBADA, registrar el cupón generado en admin y enviar correo
        if (!regResult.success && isGenesis && participantEmail) {
          console.log('[ePayco Webhook Genesis Fallback] Sincronizando Supabase y enviando confirmación directa...');
          let fallbackCoupon = null;
          if (supabaseClient && typeof supabaseClient.actualizarEstadoPago === 'function' && invoiceNumber) {
            try {
              const sbUpd = await supabaseClient.actualizarEstadoPago(invoiceNumber, 'APROBADA', refPayco, body.x_amount);
              const sbRow = sbUpd && Array.isArray(sbUpd.data) && sbUpd.data[0];
              if (sbRow && sbRow.cupon_generado_gf2028) {
                fallbackCoupon = sbRow.cupon_generado_gf2028;
                couponService.registerGenesisCouponIfMissing(fallbackCoupon, {
                  participantName,
                  eventTitle: resolvedWebhookMeta.tituloEvento,
                  referenciaPago: invoiceNumber
                });
              }
            } catch (sbErr) {
              console.warn('[ePayco Webhook Genesis Fallback Supabase]:', sbErr.message || sbErr);
            }
          }
          await emailService.sendGenesisWelcomeEmail({
            toEmail: participantEmail,
            participantName,
            orderRef: refPayco,
            invoiceNumber,
            eventSlug: resolvedWebhookMeta.eventSlug,
            edition: resolvedWebhookMeta.edition,
            tituloEvento: resolvedWebhookMeta.tituloEvento,
            lugar: resolvedWebhookMeta.lugar,
            textoRegion: resolvedWebhookMeta.textoRegion,
            modality: resolvedWebhookMeta.experiencia,
            category: resolvedWebhookMeta.experiencia,
            cuponGenerado: fallbackCoupon
          });
        }

        console.log(`[ePayco Webhook Success] Resultado de inscripción (${eventName}):`, regResult);

        return sendJson(res, 200, {
          status: 'success',
          type: 'registration',
          event: isGenesis ? 'genesis-coffee-ride' : 'gran-fondo',
          modality: isGenesis ? modality : undefined,
          participantName,
          participantEmail,
          orderRef: refPayco,
          invoice: invoiceNumber,
          message: isGenesis
            ? `Inscripción Genesis Coffee Ride (${modality}) confirmada exitosamente`
            : 'Inscripción confirmada, dorsales asignados y correos enviados',
          ref: refPayco,
          duplicate: Boolean(regResult.duplicate)
        });
      }

      // Caso Tienda de Productos: Intentar extraer items directamente de x_extra3 si viene estructurado en el payload
      let itemsToDeduct = null;
      if (body.x_extra3) {
        try {
          const parsedExtra3 = JSON.parse(body.x_extra3);
          if (Array.isArray(parsedExtra3)) {
            itemsToDeduct = parsedExtra3;
          } else if (parsedExtra3.items && Array.isArray(parsedExtra3.items)) {
            itemsToDeduct = parsedExtra3.items;
          }
        } catch (e) {
          console.log('[ePayco Webhook] x_extra3 no es JSON plano, se recurrirá a orden pendiente');
        }
      }

      const customerInfo = body.x_customer_email || body.x_extra1 || '';

      // Procesar deducción automática de inventario
      const saleResult = inventoryService.processEpaycoSale({
        orderRef: refPayco || `EPAYCO-${Date.now()}`,
        invoiceNumber,
        items: itemsToDeduct,
        customerInfo
      });

      console.log(`[ePayco Webhook Success] Resultado de venta ePayco:`, saleResult);

      return sendJson(res, 200, {
        status: 'success',
        type: 'store',
        message: 'Confirmación ePayco recibida y procesada correctamente',
        ref: refPayco,
        deducted: saleResult.success && !saleResult.duplicate,
        duplicate: Boolean(saleResult.duplicate)
      });
    } catch (err) {
      console.error('[ePayco Webhook Error]:', err);
      return sendJson(res, 500, { status: 'error', error: err.message });
    }
  }

  // 5. GET /api/admin/inventory: Panel administrativo - Listado de stock, alertas y Kardex
  if (req.method === 'GET' && decodedUrl === '/api/admin/inventory') {
    if (!checkAdminAuth(req, parsedUrl)) {
      return sendJson(res, 401, { success: false, error: 'Acceso no autorizado. Clave administrativa requerida.' });
    }

    try {
      const stockData = inventoryService.getAllStock();
      const kardexData = inventoryService.getKardex({ limit: 100 });
      return sendJson(res, 200, {
        success: true,
        ...stockData,
        kardex: kardexData
      });
    } catch (err) {
      console.error('[API Admin] Error en /api/admin/inventory:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // 6. POST /api/admin/inventory/movement: Registro manual de entradas (lotes) y salidas (catas/mermas)
  if (req.method === 'POST' && decodedUrl === '/api/admin/inventory/movement') {
    if (!checkAdminAuth(req, parsedUrl)) {
      return sendJson(res, 401, { success: false, error: 'Acceso no autorizado. Clave administrativa requerida.' });
    }

    try {
      const body = await parseRequestBody(req);
      const { sku, variantId, tipo, cantidad, motivo, referencia, usuario, notas } = body;

      if (!sku && !variantId) {
        return sendJson(res, 400, { success: false, error: 'Debe especificar el SKU o variantId' });
      }
      if (!tipo || !cantidad) {
        return sendJson(res, 400, { success: false, error: 'Tipo (ENTRADA/SALIDA) y cantidad son obligatorios' });
      }

      const result = inventoryService.recordMovement({
        sku,
        variantId,
        tipo,
        cantidad,
        motivo,
        referencia,
        usuario,
        notas
      });

      return sendJson(res, 200, { success: true, ...result });
    } catch (err) {
      console.error('[API Admin] Error en /api/admin/inventory/movement:', err.message);
      return sendJson(res, 400, { success: false, error: err.message });
    }
  }

  // ==========================================
  // CAPA API: AUTENTICACIÓN ADMINISTRATIVA
  // ==========================================

  // 7. POST /api/admin/login: Inicio de sesión protegido con credenciales de entorno
  if (req.method === 'POST' && decodedUrl === '/api/admin/login') {
    try {
      const body = await parseRequestBody(req);
      const username = (body.username || '').trim();
      const password = (body.password || '').trim();

      const isValid =
        (username === ADMIN_USER && (password === ADMIN_PASS || password === ADMIN_SECRET)) ||
        (password === ADMIN_SECRET && (!username || username === 'admin'));

      if (!isValid) {
        return sendJson(res, 401, { success: false, error: 'Usuario o contraseña administrativa incorrectos.' });
      }

      const activeUser = username || ADMIN_USER;
      const token = createSessionToken(activeUser);
      const cookieHeader = {
        'Set-Cookie': `admin_session_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`
      };

      console.log(`[Admin Auth] Sesión iniciada con éxito por usuario "${activeUser}".`);
      return sendJson(res, 200, {
        success: true,
        token,
        user: activeUser,
        message: 'Sesión administrativa autenticada'
      }, cookieHeader);
    } catch (err) {
      console.error('[Admin Auth] Error en login:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // 8. POST /api/admin/logout: Cierre de sesión y limpieza de cookies
  if (req.method === 'POST' && decodedUrl === '/api/admin/logout') {
    const cookieHeader = {
      'Set-Cookie': `admin_session_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
    };
    return sendJson(res, 200, { success: true, message: 'Sesión administrativa cerrada' }, cookieHeader);
  }

  // 9. GET /api/admin/check-session: Verificación de estado de sesión
  if (req.method === 'GET' && decodedUrl === '/api/admin/check-session') {
    const isAuthed = checkAdminAuth(req, parsedUrl);
    if (isAuthed) {
      return sendJson(res, 200, { success: true, authenticated: true });
    }
    return sendJson(res, 401, { success: false, authenticated: false, error: 'Sesión no válida o expirada' });
  }

  // ==========================================
  // CAPA API: CONSOLA DE INSCRITOS
  // ==========================================

  // 10. GET /api/admin/registrations: Listado completo de inscritos y KPIs
  if (req.method === 'GET' && decodedUrl === '/api/admin/registrations') {
    if (!checkAdminAuth(req, parsedUrl)) {
      return sendJson(res, 401, { success: false, error: 'Acceso no autorizado. Inicia sesión en el panel.' });
    }

    try {
      const registrations = registrationService.getAllRegistrations();

      // Métricas KPI segmentadas por evento y globales
      let totalRiders = 0;
      let courtesyRiders = 0;
      let totalRevenue = 0;

      const granFondo = { totalRiders: 0, macchiatoRiders: 0, espressoRiders: 0, courtesyRiders: 0, totalRevenue: 0 };
      const coffeeRide = { totalRiders: 0, vipRiders: 0, standardRiders: 0, withJerseyRiders: 0, courtesyRiders: 0, totalRevenue: 0 };
      const junior = { totalRiders: 0, courtesyRiders: 0, totalRevenue: 0 };

      registrations.forEach(r => {
        const ev = r.event || (['standard', 'vip'].includes(r.route) || (r.categoryId && r.categoryId.startsWith('genesis-')) ? 'coffee-ride' : (r.route === 'junior' ? 'junior' : 'gran-fondo'));
        r.event = ev;

        const count = r.participants ? r.participants.length : 1;
        totalRiders += count;

        const isCourtesy = r.paymentType === 'COURTESY' || r.discountPercent === 100 || r.totalAmount === 0;
        if (isCourtesy) {
          courtesyRiders += count;
        } else {
          totalRevenue += (r.totalAmount || 0);
        }

        if (ev === 'coffee-ride') {
          coffeeRide.totalRiders += count;
          const isVip = r.route === 'vip' || (r.categoryName && r.categoryName.toLowerCase().includes('vip'));
          if (isVip) {
            coffeeRide.vipRiders += count;
          } else {
            coffeeRide.standardRiders += count;
          }
          if (r.hasJersey || (r.participants && r.participants.some(p => p.hasJersey || (p.jerseySize && !p.jerseySize.toLowerCase().includes('no'))))) {
            coffeeRide.withJerseyRiders += count;
          }
          if (isCourtesy) coffeeRide.courtesyRiders += count;
          else coffeeRide.totalRevenue += (r.totalAmount || 0);
        } else if (ev === 'junior') {
          junior.totalRiders += count;
          if (isCourtesy) junior.courtesyRiders += count;
          else junior.totalRevenue += (r.totalAmount || 0);
        } else {
          granFondo.totalRiders += count;
          if (r.route === 'macchiato') granFondo.macchiatoRiders += count;
          if (r.route === 'espresso') granFondo.espressoRiders += count;
          if (isCourtesy) granFondo.courtesyRiders += count;
          else granFondo.totalRevenue += (r.totalAmount || 0);
        }
      });

      return sendJson(res, 200, {
        success: true,
        registrations,
        kpis: {
          totalRegistrations: registrations.length,
          totalRiders,
          courtesyRiders,
          totalRevenue,
          granFondo,
          coffeeRide,
          junior
        }
      });
    } catch (err) {
      console.error('[API Admin] Error en /api/admin/registrations:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // 11. GET /api/admin/export-csv: Descarga directa de archivo CSV para Microsoft Excel
  if (req.method === 'GET' && decodedUrl === '/api/admin/export-csv') {
    if (!checkAdminAuth(req, parsedUrl)) {
      return sendJson(res, 401, { success: false, error: 'Acceso no autorizado.' });
    }

    try {
      const registrations = registrationService.getAllRegistrations();
      const headers = [
        'Dorsal', 'Factura Consecutivo', 'Referencia Pago', 'Tipo de Pago', 'Valor Pagado (COP)',
        'Cupón Aplicado', 'Descuento %', 'Fecha Registro', 'Recorrido', 'Categoría Oficial',
        'Nombre del Equipo',
        'Integrante #', 'Nombres', 'Apellidos', 'Nombre Completo', 'Tipo Doc', 'Número Documento', 'Género',
        'Fecha Nacimiento', 'Edad Oficial 2027', 'Talla Jersey', 'Email Corredor', 'Teléfono WhatsApp',
        'País', 'Departamento', 'Ciudad', 'EPS o Seguro', 'Grupo Sanguíneo RH',
        'Contacto Emergencia', 'Teléfono Emergencia', 'Observaciones Médicas'
      ];

      const escapeCSV = (val) => {
        if (val === null || val === undefined) return '""';
        return `"${String(val).replace(/"/g, '""')}"`;
      };

      const rows = [];
      registrations.forEach(order => {
        (order.participants || []).forEach((p, idx) => {
          const pNombres = p.nombres || (p.fullName ? p.fullName.trim().split(/\s+/).slice(0, -1).join(' ') : '');
          const pApellidos = p.apellidos || (p.fullName ? p.fullName.trim().split(/\s+/).slice(-1).join(' ') : '');
          const pFullName = p.fullName || `${pNombres} ${pApellidos}`.trim();
          rows.push([
            escapeCSV(p.dorsalNumber || ''),
            escapeCSV(order.invoiceNumber || ''),
            escapeCSV(order.refPayco || ''),
            escapeCSV(order.paymentType === 'COURTESY' ? 'Cortesía 100%' : 'ePayco Aprobado'),
            escapeCSV(order.totalAmount || 0),
            escapeCSV(order.couponCode || 'Ninguno'),
            escapeCSV(order.discountPercent || 0),
            escapeCSV(order.paymentDate || order.createdAt || ''),
            escapeCSV(order.routeName || order.route),
            escapeCSV(order.categoryName || order.category),
            escapeCSV(order.teamName || p.teamName || 'N/A'),
            escapeCSV(`${idx + 1}/${order.participants.length}`),
            escapeCSV(pNombres),
            escapeCSV(pApellidos),
            escapeCSV(pFullName),
            escapeCSV(p.docType || 'CC'),
            escapeCSV(p.docNumber || ''),
            escapeCSV(p.gender === 'M' ? 'Masculino' : 'Femenino'),
            escapeCSV(p.birthDate || ''),
            escapeCSV(p.calculatedAge2027 || ''),
            escapeCSV(p.jerseySize || ''),
            escapeCSV(p.email || ''),
            escapeCSV(p.phone || ''),
            escapeCSV(p.country || 'Colombia'),
            escapeCSV(p.department || ''),
            escapeCSV(p.city || ''),
            escapeCSV(p.eps || ''),
            escapeCSV(p.bloodType || ''),
            escapeCSV(p.emergencyContactName || ''),
            escapeCSV(p.emergencyContactPhone || ''),
            escapeCSV(p.medicalNotes || 'Ninguna')
          ].join(';'));
        });
      });

      // UTF-8 BOM (\uFEFF) para compatibilidad nativa con Excel
      const csvData = '\uFEFF' + [headers.map(escapeCSV).join(';'), ...rows].join('\r\n');

      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="Inscritos_Tour_del_Cafe_${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-cache'
      });
      res.end(csvData);
      return;
    } catch (err) {
      console.error('[API Admin] Error en /api/admin/export-csv:', err);
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // ==========================================
  // CAPA API: GESTIÓN DE CUPONES & CORTESÍAS
  // ==========================================

  // 12. GET /api/admin/coupons: Obtiene listado de todos los cupones
  if (req.method === 'GET' && decodedUrl === '/api/admin/coupons') {
    if (!checkAdminAuth(req, parsedUrl)) {
      return sendJson(res, 401, { success: false, error: 'Acceso no autorizado.' });
    }
    return sendJson(res, 200, { success: true, coupons: couponService.getAllCoupons() });
  }

  // 13. POST /api/admin/coupons: Crear nuevo cupón
  if (req.method === 'POST' && decodedUrl === '/api/admin/coupons') {
    if (!checkAdminAuth(req, parsedUrl)) {
      return sendJson(res, 401, { success: false, error: 'Acceso no autorizado.' });
    }
    try {
      const body = await parseRequestBody(req);
      const coupon = couponService.createCoupon(body);
      return sendJson(res, 200, { success: true, coupon });
    } catch (err) {
      return sendJson(res, 400, { success: false, error: err.message });
    }
  }

  // 14. POST /api/admin/coupons/update: Actualizar cupón existente
  if (req.method === 'POST' && decodedUrl === '/api/admin/coupons/update') {
    if (!checkAdminAuth(req, parsedUrl)) {
      return sendJson(res, 401, { success: false, error: 'Acceso no autorizado.' });
    }
    try {
      const body = await parseRequestBody(req);
      const coupon = couponService.updateCoupon(body.code, body);
      return sendJson(res, 200, { success: true, coupon });
    } catch (err) {
      return sendJson(res, 400, { success: false, error: err.message });
    }
  }

  // 15. POST /api/admin/coupons/delete: Eliminar cupón
  if (req.method === 'POST' && decodedUrl === '/api/admin/coupons/delete') {
    if (!checkAdminAuth(req, parsedUrl)) {
      return sendJson(res, 401, { success: false, error: 'Acceso no autorizado.' });
    }
    try {
      const body = await parseRequestBody(req);
      const deleted = couponService.deleteCoupon(body.code);
      return sendJson(res, 200, { success: true, deleted });
    } catch (err) {
      return sendJson(res, 400, { success: false, error: err.message });
    }
  }

  // ==========================================
  // SERVIDOR DE ARCHIVOS ESTÁTICOS
  // ==========================================
  let targetPath = decodedUrl;

  // Limpiar parámetros query residuales si vinieron codificados en la ruta (%3F)
  if (targetPath.includes('?')) {
    targetPath = targetPath.split('?')[0];
  }

  // Enrutamiento seguro para el panel de administración
  const isAdminRoute = decodedUrl === '/admin' || decodedUrl.startsWith('/admin/');
  if (isAdminRoute) {
    const isLoginView = decodedUrl === '/admin/login' || decodedUrl === '/admin/login.html';
    const isAuthed = checkAdminAuth(req, parsedUrl);

    if (isLoginView) {
      if (isAuthed) {
        res.writeHead(302, { 'Location': '/admin/dashboard.html' });
        res.end();
        return;
      }
      targetPath = '/admin/login.html';
    } else {
      if (!isAuthed) {
        res.writeHead(302, { 'Location': '/admin/login.html' });
        res.end();
        return;
      }
      if (decodedUrl === '/admin' || decodedUrl === '/admin/' || decodedUrl === '/admin/dashboard' || decodedUrl === '/admin/dashboard.html') {
        targetPath = '/admin/dashboard.html';
      }
    }
  }

  if (targetPath === '/' || targetPath.endsWith('/')) {
    targetPath = targetPath + 'index.html';
  }

  // Rutas directas limpias
  if (targetPath === '/inscripciones' || targetPath === '/inscripciones.html') {
    targetPath = '/inscripciones.html';
  }
  if (targetPath === '/proyecto' || targetPath === '/proyecto.pdf' || targetPath === '/proyecto-fest' || targetPath === '/proyecto-fest.pdf') {
    targetPath = '/assets/Proyecto Tour del Café Fest 2027-2028.pdf';
  }
  if (targetPath === '/presentacion' || targetPath === '/presentacion.pdf' || targetPath === '/presentacion-tour-del-cafe.pdf' || targetPath === '/presentacion-tour-del-cafe') {
    targetPath = '/assets/Presentación Tour del Café 2027-2028.pdf';
  }

  const candidatePath = path.join(root, targetPath);

  if (!candidatePath.startsWith(root)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  try {
    const now = Date.now();
    let cached = staticCache.get(candidatePath);

    // Servir desde caché en memoria si el TTL sigue vigente (evita bloqueos de disco bajo concurrencia)
    if (cached && (now - cached.checkedAt) < STATIC_STAT_TTL_MS && !req.headers.range) {
      if (req.headers['if-none-match'] === cached.etag) {
        res.writeHead(304, {
          'ETag': cached.etag,
          'Cache-Control': cached.cacheControl
        });
        res.end();
        return;
      }

      const acceptEncoding = req.headers['accept-encoding'] || '';
      const useGzip = cached.gzipBuffer && acceptEncoding.includes('gzip');
      const body = useGzip ? cached.gzipBuffer : cached.buffer;
      const headers = {
        'Content-Type': cached.contentType,
        'Content-Length': body.length,
        'ETag': cached.etag,
        'Cache-Control': cached.cacheControl,
        'Vary': 'Accept-Encoding'
      };
      if (useGzip) headers['Content-Encoding'] = 'gzip';

      if (req.method === 'HEAD') {
        res.writeHead(200, headers);
        res.end();
        return;
      }

      res.writeHead(200, headers);
      res.end(body);
      return;
    }

    const resolved = await resolveStaticFile(candidatePath);
    if (!resolved) {
      const acceptsHtml = (req.headers.accept || '').includes('text/html');
      if ((req.method === 'GET' || req.method === 'HEAD') && acceptsHtml) {
        const body404 = get404Html();
        res.writeHead(404, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': body404.length,
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'X-Content-Type-Options': 'nosniff'
        });
        if (req.method === 'HEAD') {
          res.end();
        } else {
          res.end(body404);
        }
        return;
      }

      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end('Not Found');
      return;
    }

    const { filePath, stats } = resolved;
    const ext = path.extname(filePath).toLowerCase();
    const contentType = mimeTypes[ext] || 'application/octet-stream';
    const totalSize = stats.size;
    const etag = `"${totalSize}-${Math.floor(stats.mtimeMs)}"`;
    const cacheControl = getCacheControlForExt(ext);

    // Soporte obligatorio de HTTP 206 Partial Content para streaming en iOS Safari y Android
    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

      if (isNaN(start) || start >= totalSize || end >= totalSize || start > end) {
        res.writeHead(416, {
          'Content-Range': `bytes */${totalSize}`
        });
        res.end();
        return;
      }

      const chunkSize = (end - start) + 1;
      const fileStream = fs.createReadStream(filePath, { start, end });
      fileStream.on('error', () => {
        if (!res.headersSent) res.statusCode = 500;
        res.end();
      });
      res.on('close', () => fileStream.destroy());

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': contentType,
        'Cache-Control': cacheControl
      });
      fileStream.pipe(res);
      return;
    }

    if (req.headers['if-none-match'] === etag) {
      if (cached) cached.checkedAt = now;
      res.writeHead(304, {
        'ETag': etag,
        'Cache-Control': cacheControl
      });
      res.end();
      return;
    }

    // Cachear en memoria archivos estáticos <= 2MB (JS, CSS, HTML, SVG, JSON, imágenes pequeñas)
    if (totalSize <= MAX_STATIC_CACHE_BYTES) {
      if (!cached || cached.etag !== etag) {
        const buffer = await fs.promises.readFile(filePath);
        const gzipBuffer = COMPRESSIBLE_EXTS.has(ext) ? await gzipAsync(buffer) : null;
        cached = {
          filePath,
          buffer,
          gzipBuffer,
          contentType,
          etag,
          cacheControl,
          checkedAt: now
        };
        staticCache.set(candidatePath, cached);
      } else {
        cached.checkedAt = now;
      }

      const acceptEncoding = req.headers['accept-encoding'] || '';
      const useGzip = cached.gzipBuffer && acceptEncoding.includes('gzip');
      const body = useGzip ? cached.gzipBuffer : cached.buffer;
      const headers = {
        'Content-Type': contentType,
        'Content-Length': body.length,
        'ETag': etag,
        'Cache-Control': cacheControl,
        'Vary': 'Accept-Encoding'
      };
      if (useGzip) headers['Content-Encoding'] = 'gzip';

      if (req.method === 'HEAD') {
        res.writeHead(200, headers);
        res.end();
        return;
      }

      res.writeHead(200, headers);
      res.end(body);
      return;
    }

    // Streaming seguro para archivos grandes (> 2MB, ej. videos y PDFs)
    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': totalSize,
        'Accept-Ranges': 'bytes',
        'ETag': etag,
        'Cache-Control': cacheControl
      });
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
    res.on('close', () => stream.destroy());

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': totalSize,
      'Accept-Ranges': 'bytes',
      'ETag': etag,
      'Cache-Control': cacheControl
    });
    stream.pipe(res);
  } catch (err) {
    console.error('[Server] Error sirviendo archivo estático:', err.message);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end('Internal Server Error');
    } else {
      res.end();
    }
  }
});

// Ajuste de timeouts para evitar errores 502/503 detrás del proxy inverso de Hostinger
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(port, () => {
  console.log(`[Server] Servidor ejecutándose en http://localhost:${port}/`);
});
