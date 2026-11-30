/**
 * MAPA CENTRALIZADO DE EXPERIENCIAS Y SEDES - TOUR DEL CAFÉ
 * Configuración universal (Navegador + Node.js) para inscripciones, checkout ePayco,
 * persistencia en Supabase y correos dinámicos de confirmación.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TDC_EVENTS_CONFIG = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EVENTS_MAP = {
    'genesis': {
      slug: 'genesis',
      edition: 'origen',
      tituloEvento: 'Genesis Coffee Ride • Origen Quindío',
      tituloCorto: 'Genesis Coffee Ride',
      lugar: 'Quindío, Colombia',
      textoRegion: 'en las mejores rutas cafeteras del Quindío y el Eje Cafetero',
      modalidades: {
        standard: {
          id: 'genesis-standard',
          nombre: 'Experiencia Origen Quindío',
          tipo: 'esencial',
          notaCorreo: 'Modalidad Esencial: Incluye kit oficial, rodada junto a las estrellas del ciclismo, café de especialidad y soporte integral en ruta.'
        },
        vip: {
          id: 'genesis-vip',
          nombre: 'Experiencia VIP Origen Quindío',
          tipo: 'vip',
          notaCorreo: 'Paquete VIP Exclusivo: Incluye KIT Genesis VIP, T-Shirt Oficial Conmemorativa, inmersión cafetera de día completo (Miércoles), Coffee Ride VIP + catación + cena de lanzamiento (Jueves) y rodada Genesis El Origen (Viernes).'
        }
      }
    },
    'genesis-arrieros': {
      slug: 'genesis-arrieros',
      edition: 'arrieros',
      tituloEvento: 'Genesis Coffee Ride • Arrieros Antioquia',
      tituloCorto: 'Genesis Coffee Ride',
      lugar: 'Antioquia, Colombia',
      textoRegion: 'en las legendarias montañas cafeteras de Antioquia',
      modalidades: {
        standard: {
          id: 'genesis-arrieros-standard',
          nombre: 'Experiencia Arrieros Antioquia',
          tipo: 'esencial',
          notaCorreo: 'Modalidad Esencial: Incluye kit oficial, rodada junto a las estrellas del ciclismo, café de especialidad y soporte integral en ruta.'
        },
        vip: {
          id: 'genesis-arrieros-vip',
          nombre: 'Experiencia VIP Arrieros Antioquia',
          tipo: 'vip',
          notaCorreo: 'Paquete VIP Exclusivo: Incluye KIT Genesis VIP, T-Shirt Oficial Conmemorativa, Coffee Ride VIP + catación de orígenes (Sábado) y rodada Genesis Coffee Ride – Arrieros (Domingo).'
        }
      }
    },
    'gran-fondo': {
      slug: 'gran-fondo',
      edition: 'gran-fondo',
      tituloEvento: 'Tour del Café Gran Fondo 2027',
      tituloCorto: 'Tour del Café Gran Fondo',
      lugar: 'Quindío, Colombia',
      textoRegion: 'en las emblemáticas carreteras del Paisaje Cultural Cafetero',
      modalidades: {
        macchiato: {
          id: 'macchiato',
          nombre: 'Reto Macchiato (127 km)',
          tipo: 'gran-fondo',
          notaCorreo: 'Incluye kit oficial de competencia, chip electrónico de cronometraje, hidratación y alimentación en ruta.'
        },
        espresso: {
          id: 'espresso',
          nombre: 'Reto Espresso (115 km)',
          tipo: 'gran-fondo',
          notaCorreo: 'Incluye kit oficial de competencia, chip electrónico de cronometraje, hidratación y alimentación en ruta.'
        }
      }
    }
  };

  /**
   * Resuelve el slug del evento ('genesis' | 'genesis-arrieros' | 'gran-fondo')
   */
  function resolveEventSlug(input = {}) {
    const rawSlug = (input.eventSlug || input.slug || '').toString().trim().toLowerCase();
    if (rawSlug && EVENTS_MAP[rawSlug]) return rawSlug;

    const edition = (input.edition || input.genesisEdition || '').toString().trim().toLowerCase();
    if (edition === 'arrieros') return 'genesis-arrieros';
    if (edition === 'origen') return 'genesis';

    const combined = [
      input.eventSlug,
      input.event,
      input.evento,
      input.eventName,
      input.tituloEvento,
      input.categoryId,
      input.categoryName,
      input.categoria,
      input.modality,
      input.lugar,
      input.datosAdicionales && input.datosAdicionales.eventSlug,
      input.datosAdicionales && input.datosAdicionales.edition,
      input.datosAdicionales && input.datosAdicionales.lugar
    ]
      .filter(Boolean)
      .map(v => String(v).toLowerCase())
      .join(' ');

    if (combined.includes('arriero') || combined.includes('antioquia')) {
      return 'genesis-arrieros';
    }
    if (combined.includes('gran fondo') || combined.includes('gran-fondo') || combined.includes('macchiato') || combined.includes('espresso')) {
      return 'gran-fondo';
    }
    return 'genesis';
  }

  /**
   * Resuelve toda la metadata oficial de un evento + experiencia
   */
  function resolveEventExperience(input = {}) {
    const slug = resolveEventSlug(input);
    const eventCfg = EVENTS_MAP[slug] || EVENTS_MAP['genesis'];
    const extra = input.datosAdicionales || input.datos_adicionales || {};

    const modalityCheck = [
      input.option,
      input.genesisOption,
      input.route,
      input.modalidadId,
      input.categoryId,
      input.categoryName,
      input.categoria,
      input.experiencia,
      input.modality,
      extra.genesisOption
    ]
      .filter(Boolean)
      .map(v => String(v).toLowerCase())
      .join(' ');

    const isVip = input.isVip === true || modalityCheck.includes('vip');
    let modCfg = null;

    if (slug === 'gran-fondo') {
      modCfg = modalityCheck.includes('espresso')
        ? eventCfg.modalidades.espresso
        : eventCfg.modalidades.macchiato;
    } else {
      modCfg = isVip ? eventCfg.modalidades.vip : eventCfg.modalidades.standard;
    }

    // Preservar categoría específica si ya viene con nombre de experiencia válido (no genérico "Standard")
    const rawCat = (input.experiencia || input.categoria || input.categoryName || '').toString().trim();
    const isGenericLabel = !rawCat || ['standard', 'inscripción standard', 'inscripcion standard', 'experiencia vip', 'vip'].includes(rawCat.toLowerCase());
    const experiencia = isGenericLabel ? modCfg.nombre : rawCat;

    return {
      eventSlug: eventCfg.slug,
      edition: eventCfg.edition,
      tituloEvento: (input.tituloEvento || eventCfg.tituloEvento).trim(),
      tituloCorto: eventCfg.tituloCorto,
      lugar: (extra.lugar || input.lugar || eventCfg.lugar).trim(),
      textoRegion: (extra.textoRegion || input.textoRegion || eventCfg.textoRegion).trim(),
      experiencia,
      modalidadId: modCfg.id,
      tipoModalidad: modCfg.tipo,
      isVip,
      notaCorreo: modCfg.notaCorreo
    };
  }

  return {
    EVENTS_MAP,
    resolveEventSlug,
    resolveEventExperience
  };
});
