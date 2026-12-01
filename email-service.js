const nodemailer = require('nodemailer');
const eventsConfig = require('./config/events-config');

let supabaseClient = null;
try {
  supabaseClient = require('./supabase-client');
} catch (e) {
  console.warn('[EmailService] supabase-client no cargado:', e.message);
}

// 1. Configuración de transporte SMTP Hostinger
const smtpUser = process.env.SMTP_USER || 'info@tourdelcafe.org';
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.hostinger.com',
  port: parseInt(process.env.SMTP_PORT || '465', 10),
  secure: true,
  auth: {
    user: smtpUser,
    pass: process.env.SMTP_PASS || ''
  }
});

/**
 * Consulta la fila real de inscripción en Supabase por referencia_pago o epayco_ref
 */
async function fetchSupabaseRegistrationRecord(referenciaPago, epaycoRef) {
  if (!supabaseClient || typeof supabaseClient.getClient !== 'function') return null;
  const client = supabaseClient.getClient();
  try {
    if (referenciaPago) {
      const res = await client.from('inscripciones').select('*').eq('referencia_pago', referenciaPago);
      if (res && !res.error && Array.isArray(res.data) && res.data.length > 0) {
        return res.data[0];
      }
    }
    if (epaycoRef) {
      const res = await client.from('inscripciones').select('*').eq('epayco_ref', epaycoRef);
      if (res && !res.error && Array.isArray(res.data) && res.data.length > 0) {
        return res.data[0];
      }
    }
  } catch (err) {
    console.warn('[EmailService] No se pudo consultar Supabase para hidratar correo:', err.message || err);
  }
  return null;
}

/**
 * Normaliza la modalidad del Genesis Coffee Ride usando el mapa centralizado de experiencias
 */
function normalizarModalidadGenesis(modality, extraContext = {}) {
  const resolved = eventsConfig.resolveEventExperience({
    ...extraContext,
    modality
  });
  return resolved.experiencia;
}

/**
 * Template HTML premium y 100% dinámico para confirmación de Genesis Coffee Ride
 * Soporta metadata estructurada { tituloEvento, lugar, textoRegion, experiencia, isVip, notaCorreo }
 * o una cadena de modalidad por compatibilidad.
 */
function generarPlantillaGenesisHtml(nombre, orderRef, modalidadOrMeta) {
  const inputMeta = (typeof modalidadOrMeta === 'object' && modalidadOrMeta !== null)
    ? modalidadOrMeta
    : { modality: modalidadOrMeta };

  const meta = eventsConfig.resolveEventExperience(inputMeta);
  const { tituloEvento, lugar, textoRegion, experiencia, isVip, notaCorreo } = meta;
  const cuponGenerado = (inputMeta.cuponGenerado || inputMeta.cupon_generado_gf2028 || '').toString().trim();

  const badgeModalidad = isVip
    ? '⭐ PAQUETE VIP EXCLUSIVO'
    : '☕ MODALIDAD ESENCIAL';

  const cuponSectionHtml = cuponGenerado ? `
        <!-- Cupón Exclusivo 20% Gran Fondo 2028 -->
        <div style="background-color: #1C1817; border: 2px solid #D35400; border-radius: 10px; padding: 24px 20px; margin: 26px 0; text-align: center;">
          <div style="font-size: 11px; letter-spacing: 2px; text-transform: uppercase; color: #D35400; font-weight: 800; margin-bottom: 10px;">
            TU CÓDIGO EXCLUSIVO • 20% DTO. GRAN FONDO 2028
          </div>
          <div style="display: inline-block; background-color: rgba(211, 84, 0, 0.14); border: 1px dashed #D35400; border-radius: 8px; padding: 12px 26px; margin: 6px 0 14px 0; font-family: monospace; font-size: 26px; font-weight: 800; letter-spacing: 3px; color: #ffffff;">
            ${cuponGenerado}
          </div>
          <p style="margin: 0; font-size: 13px; color: #e2dad0; line-height: 1.6;">
            Por ser parte de nuestra edición fundacional Genesis Coffee Ride, has desbloqueado un 20% de descuento personal para tu inscripción al Tour del Café Gran Fondo 2028. Conserva este código para redimirlo en tourdelcafe.org cuando abramos registros.
          </p>
        </div>` : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>¡Inscripción Confirmada! - ${tituloEvento}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0f0e0d; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f5f2eb; -webkit-font-smoothing: antialiased;">
  <div style="background-color: #0f0e0d; padding: 40px 15px; min-height: 100%;">
    <div style="background-color: #1a1614; max-width: 600px; margin: 0 auto; border-radius: 12px; border: 1px solid rgba(212, 163, 115, 0.25); overflow: hidden; box-shadow: 0 12px 40px rgba(0,0,0,0.6);">
      
      <!-- Encabezado con identidad de marca dinámica por sede -->
      <div style="background: linear-gradient(135deg, #2c1f19 0%, #171311 100%); padding: 36px 28px; text-align: center; border-bottom: 2px solid #d4a373;">
        <span style="display: inline-block; font-size: 11px; letter-spacing: 2.5px; text-transform: uppercase; color: #d4a373; font-weight: 700; margin-bottom: 8px;">The Cycling Company presenta</span>
        <h1 style="color: #ffffff; font-size: 26px; margin: 0 0 8px 0; font-weight: 800; letter-spacing: 0.5px;">¡Inscripción Confirmada!</h1>
        <p style="color: #c9b09a; font-size: 15px; margin: 0; font-weight: 500;">Genesis Coffee Ride • ${lugar}</p>
      </div>

      <!-- Contenido Principal -->
      <div style="padding: 35px 30px; color: #eae5dc; line-height: 1.6; font-size: 15px;">
        <p style="margin-top: 0; font-size: 17px; color: #ffffff;">Hola <strong>${nombre}</strong>,</p>
        
        <p>Tu registro al <strong>${tituloEvento}</strong> fue aprobado exitosamente. ¡Estamos listos para vivir una experiencia inolvidable ${textoRegion}!</p>

        <!-- Resumen de la Orden -->
        <div style="background-color: #241d19; border: 1px solid rgba(212, 163, 115, 0.25); border-left: 4px solid #d4a373; border-radius: 8px; padding: 22px; margin: 25px 0;">
          <h3 style="color: #d4a373; font-size: 13px; text-transform: uppercase; letter-spacing: 1.5px; margin: 0 0 16px 0; font-weight: 700;">Resumen de la orden</h3>
          
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr>
              <td style="padding: 7px 0; color: #a89f91; width: 45%;"><strong>Referencia ePayco:</strong></td>
              <td style="padding: 7px 0; color: #ffffff; font-weight: 700; font-family: monospace; font-size: 15px;">${orderRef}</td>
            </tr>
            <tr>
              <td style="padding: 7px 0; color: #a89f91;"><strong>Experiencia / Categoría:</strong></td>
              <td style="padding: 7px 0; color: #d4a373; font-weight: 700; font-size: 15px;">${experiencia}</td>
            </tr>
            <tr>
              <td style="padding: 7px 0; color: #a89f91;"><strong>Estado:</strong></td>
              <td style="padding: 7px 0; color: #4ade80; font-weight: 600;">Pago Aprobado / Confirmado</td>
            </tr>
            <tr>
              <td style="padding: 7px 0; color: #a89f91;"><strong>Lugar:</strong></td>
              <td style="padding: 7px 0; color: #eae5dc;">${lugar}</td>
            </tr>
          </table>

          <!-- Detalle adicional según modalidad (VIP vs. Esencial) -->
          <div style="margin-top: 16px; padding: 12px 14px; background-color: rgba(212, 163, 115, 0.08); border: 1px solid rgba(212, 163, 115, 0.25); border-radius: 6px;">
            <div style="font-size: 11px; font-weight: 700; letter-spacing: 1px; color: #d4a373; margin-bottom: 4px;">${badgeModalidad}</div>
            <p style="margin: 0; font-size: 13px; color: #e2dad0; line-height: 1.5;">${notaCorreo}</p>
          </div>
        </div>
${cuponSectionHtml}
        <p>Próximamente recibirás detalles de logística, agenda oficial del evento, cronograma de salida y entrega de kits oficiales para que tengas todo listo para tu rodada.</p>

        <p>Si tienes alguna duda o inquietud con respecto a tu participación, puedes responder directamente a este correo electrónico (<strong style="color: #d4a373;">info@tourdelcafe.org</strong>) y nuestro equipo te atenderá con gusto.</p>

        <!-- Cierre y Firma Obligatoria -->
        <div style="margin-top: 36px; padding-top: 24px; border-top: 1px solid rgba(255, 255, 255, 0.1);">
          <p style="margin: 0; color: #d4a373; font-size: 15px; font-weight: 700;">El equipo de The Cycling Company.</p>
          <p style="margin: 4px 0 0 0; color: #8c827a; font-size: 12px;">Tour del Café • ${tituloEvento} • ${lugar}</p>
        </div>
      </div>

    </div>
  </div>
</body>
</html>`;
}

/**
 * Template HTML para el Tour del Café Gran Fondo
 */
function generarPlantillaGranFondoHtml(nombre, ref, reto) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>¡Inscripción Confirmada! - Tour del Café Gran Fondo</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0f0e0d; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f5f2eb;">
  <div style="background-color: #0f0e0d; padding: 40px 15px;">
    <div style="background-color: #1a1614; max-width: 600px; margin: 0 auto; border-radius: 12px; border: 1px solid rgba(212, 163, 115, 0.25); overflow: hidden; box-shadow: 0 12px 40px rgba(0,0,0,0.6);">
      
      <div style="background: linear-gradient(135deg, #2c1f19 0%, #171311 100%); padding: 36px 28px; text-align: center; border-bottom: 2px solid #d4a373;">
        <span style="display: inline-block; font-size: 11px; letter-spacing: 2px; text-transform: uppercase; color: #d4a373; font-weight: 700; margin-bottom: 8px;">The Cycling Company</span>
        <h1 style="color: #ffffff; font-size: 26px; margin: 0 0 8px 0; font-weight: 800;">¡Inscripción Confirmada!</h1>
        <p style="color: #c9b09a; font-size: 15px; margin: 0;">Tour del Café Gran Fondo 2027</p>
      </div>

      <div style="padding: 35px 30px; color: #eae5dc; line-height: 1.6; font-size: 15px;">
        <p style="margin-top: 0; font-size: 17px; color: #ffffff;">Hola <strong>${nombre}</strong>,</p>
        <p>Tu inscripción para el <strong>Tour del Café Gran Fondo 2027</strong> ha sido procesada y aprobada exitosamente.</p>

        <div style="background-color: #241d19; border: 1px solid rgba(212, 163, 115, 0.25); border-left: 4px solid #d4a373; border-radius: 8px; padding: 20px; margin: 25px 0;">
          <h3 style="color: #d4a373; font-size: 13px; text-transform: uppercase; letter-spacing: 1.5px; margin: 0 0 14px 0; font-weight: 700;">Resumen de la orden</h3>
          <p style="margin: 6px 0;"><strong style="color: #a89f91;">Referencia ePayco:</strong> <span style="color: #ffffff; font-family: monospace; font-weight: 700;">${ref}</span></p>
          <p style="margin: 6px 0;"><strong style="color: #a89f91;">Modalidad / Reto:</strong> <span style="color: #d4a373; font-weight: 700;">${reto}</span></p>
          <p style="margin: 6px 0;"><strong style="color: #a89f91;">Fecha del Evento:</strong> Febrero 2027 - Quindío, Colombia</p>
        </div>

        <p>En las próximas semanas te enviaremos más detalles sobre el cronograma oficial y la entrega de kits.</p>
        <p>Si tienes preguntas, puedes responder directamente a este correo.</p>

        <div style="margin-top: 36px; padding-top: 24px; border-top: 1px solid rgba(255, 255, 255, 0.1);">
          <p style="margin: 0; color: #d4a373; font-size: 15px; font-weight: 700;">El equipo de The Cycling Company.</p>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Enviar correo de bienvenida y confirmación para Genesis Coffee Ride
 * Hidrata los datos reales desde Supabase cuando está disponible la referencia_pago / epayco_ref
 */
async function sendGenesisWelcomeEmail(toEmail, participantName, orderRef, modality) {
  let email = toEmail;
  let nombre = participantName;
  let ref = orderRef;
  let mod = modality;
  let extraContext = {};

  if (typeof toEmail === 'object' && toEmail !== null) {
    email = toEmail.toEmail || toEmail.email || toEmail.to;
    nombre = toEmail.participantName || toEmail.name || toEmail.fullName;
    ref = toEmail.orderRef || toEmail.ref || toEmail.refPayco;
    mod = toEmail.modality || toEmail.category || toEmail.categoryName || toEmail.route;
    extraContext = {
      referenciaPago: toEmail.referenciaPago || toEmail.invoiceNumber || toEmail.invoice,
      eventSlug: toEmail.eventSlug,
      edition: toEmail.edition || toEmail.genesisEdition,
      tituloEvento: toEmail.tituloEvento || toEmail.eventTitle,
      evento: toEmail.evento,
      categoria: toEmail.categoria || toEmail.categoryName || toEmail.category,
      lugar: toEmail.lugar,
      textoRegion: toEmail.textoRegion,
      cuponGenerado: toEmail.cuponGenerado || toEmail.cupon_generado_gf2028 || null,
      datosAdicionales: toEmail.datosAdicionales || toEmail.datos_adicionales
    };
  }

  try {
    // Consultar registro en Supabase para garantizar coincidencia 100% real de sede, experiencia y cupón generado
    const sbRecord = await fetchSupabaseRegistrationRecord(extraContext.referenciaPago, ref);
    if (sbRecord) {
      if (!email && sbRecord.email) email = sbRecord.email;
      if ((!nombre || nombre === 'Participante') && (sbRecord.nombres || sbRecord.apellidos)) {
        nombre = `${sbRecord.nombres || ''} ${sbRecord.apellidos || ''}`.trim();
      }
      extraContext = {
        ...extraContext,
        evento: sbRecord.evento || extraContext.evento,
        categoria: sbRecord.categoria || extraContext.categoria,
        cuponGenerado: sbRecord.cupon_generado_gf2028 || extraContext.cuponGenerado,
        datosAdicionales: {
          ...(extraContext.datosAdicionales || {}),
          ...(sbRecord.datos_adicionales || {})
        }
      };
    }

    if (!email) {
      console.warn('[Genesis Email Warning] No se proporcionó correo de destinatario.');
      return { success: false, error: 'Correo de destinatario faltante' };
    }

    const cleanNombre = (nombre || 'Ciclista').toString().trim();
    const cleanRef = (ref || 'N/A').toString().trim();
    const resolved = eventsConfig.resolveEventExperience({
      ...extraContext,
      modality: mod
    });
    const templatePayload = {
      ...resolved,
      cuponGenerado: extraContext.cuponGenerado || null
    };

    const fromSender = `"${resolved.tituloEvento}" <${smtpUser}>`;

    const mailOptions = {
      from: fromSender,
      to: email.toString().trim(),
      replyTo: 'info@tourdelcafe.org',
      subject: `¡Bienvenido al ${resolved.tituloEvento}! - Confirmación de Inscripción`,
      html: generarPlantillaGenesisHtml(cleanNombre, cleanRef, templatePayload)
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[Genesis Email Success] Correo enviado a ${email} | Evento: ${resolved.tituloEvento} | Lugar: ${resolved.lugar} | Experiencia: ${resolved.experiencia} | Cupón GF28: ${templatePayload.cuponGenerado || 'N/A'} | Ref: ${cleanRef} | MessageId: ${info.messageId}`);
    return {
      success: true,
      messageId: info.messageId,
      modality: resolved.experiencia,
      eventTitle: resolved.tituloEvento,
      lugar: resolved.lugar,
      cuponGenerado: templatePayload.cuponGenerado
    };
  } catch (error) {
    console.error(`[Genesis Email Error] Error enviando correo Genesis a ${email || 'destinatario'}:`, error);
    return { success: false, error: error.message };
  }
}

/**
 * Enviar correo de bienvenida para Tour del Café Gran Fondo
 */
async function sendWelcomeEmail(toEmail, participantName, orderRef, category) {
  try {
    if (!toEmail) {
      console.warn('[Email Warning] No se proporcionó correo de destinatario.');
      return { success: false, error: 'Correo de destinatario faltante' };
    }

    const nombre = participantName || 'Ciclista';
    const ref = orderRef || 'N/A';
    const reto = category || 'Gran Fondo';
    const fromSender = `"Tour del Café Gran Fondo" <${smtpUser}>`;

    const mailOptions = {
      from: fromSender,
      to: toEmail.toString().trim(),
      replyTo: 'info@tourdelcafe.org',
      subject: '¡Bienvenido al Tour del Café Gran Fondo 2027! - Confirmación de Inscripción',
      html: generarPlantillaGranFondoHtml(nombre, ref, reto)
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('[Email] Correo enviado exitosamente:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('[Email Error] Error enviando correo:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Función unificada y modular para enviar confirmación según el evento
 */
async function sendConfirmationEmail({ event, eventSlug, edition, toEmail, participantName, orderRef, invoiceNumber, modality, category, lugar, textoRegion, datosAdicionales }) {
  const isGenesis = (event && (event.includes('genesis') || event.includes('coffee-ride'))) ||
    (eventSlug && eventSlug.includes('genesis')) ||
    (modality && ['standard', 'vip', 'origen', 'arrieros'].some(m => modality.toString().toLowerCase().includes(m))) ||
    (category && ['genesis', 'origen', 'arrieros'].some(m => category.toString().toLowerCase().includes(m)));

  if (isGenesis) {
    return await sendGenesisWelcomeEmail({
      toEmail,
      participantName,
      orderRef,
      invoiceNumber,
      eventSlug,
      edition,
      modality: modality || category,
      category,
      lugar,
      textoRegion,
      datosAdicionales
    });
  }

  return await sendWelcomeEmail(toEmail, participantName, orderRef, category || modality);
}

module.exports = {
  transporter,
  sendGenesisWelcomeEmail,
  sendWelcomeEmail,
  sendConfirmationEmail,
  generarPlantillaGenesisHtml,
  normalizarModalidadGenesis
};
