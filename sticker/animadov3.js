
const express = require('express')
const { spawn } = require('child_process')
const fs = require('fs').promises
const fsSync = require('fs')
const os = require('os')
const path = require('path')

const router = express.Router()

const DURACION = 2
const WIDTH = 720
const HEIGHT = 720
const FPS = 30

const FONT_PATH = path.join(__dirname, 'TabarraPro.ttf')
const EMOJI_DIR = path.join(__dirname, 'emojis')

// ======================================================
// CONFIGURACIÓN DEL TEXTO
// ======================================================

const MARGEN_X = 65
const MARGEN_Y = 65
const TAMANO_MAXIMO = 64
const TAMANO_MINIMO = 16
const ESPACIADO_LINEAS = 1.25

// ======================================================
// DETECTAR EMOJIS
// ======================================================

const segmentador = new Intl.Segmenter('es', {
  granularity: 'grapheme'
})

function esEmoji(texto) {
  return /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(texto)
}

function obtenerEmoji(texto) {
  const codigo = Array.from(texto)
    .map(c => c.codePointAt(0).toString(16))
    .filter(c => c !== 'fe0f')
    .join('-')

  const archivo = path.join(EMOJI_DIR, `${codigo}.png`)

  if (fsSync.existsSync(archivo)) {
    return archivo
  }

  return null
}

// ======================================================
// DIVIDIR TEXTO EN TOKENS
// ======================================================

function crearTokens(texto, fontSize) {
  const tokens = []

  for (const elemento of segmentador.segment(texto)) {
    const caracter = elemento.segment

    if (esEmoji(caracter)) {
      const archivo = obtenerEmoji(caracter)

      if (archivo) {
        tokens.push({
          tipo: 'emoji',
          texto: caracter,
          archivo,
          ancho: fontSize
        })
        continue
      }
    }

    let ancho

    if (/\s/.test(caracter)) {
      ancho = fontSize * 0.32
    } else if (/[ilíI.,:;'!|]/.test(caracter)) {
      ancho = fontSize * 0.28
    } else if (/[MWÁÉÍÓÚÑ@%&]/.test(caracter)) {
      ancho = fontSize * 0.85
    } else if (/[A-Z0-9]/.test(caracter)) {
      ancho = fontSize * 0.64
    } else if (caracter.codePointAt(0) > 255) {
      ancho = fontSize
    } else {
      ancho = fontSize * 0.55
    }

    tokens.push({
      tipo: 'texto',
      texto: caracter,
      ancho
    })
  }

  return tokens
}

// ======================================================
// MEDIR TEXTO
// ======================================================

function medirTexto(texto, fontSize) {
  return crearTokens(texto, fontSize)
    .reduce((total, token) => total + token.ancho, 0)
}

// ======================================================
// DIVIDIR LÍNEA
// ======================================================

function dividirLinea(texto, fontSize, anchoMaximo) {
  const tokens = crearTokens(texto, fontSize)
  const palabras = []

  let palabra = []

  for (const token of tokens) {
    if (token.tipo === 'texto' && /\s/.test(token.texto)) {
      if (palabra.length) {
        palabras.push(palabra)
        palabra = []
      }
    } else {
      palabra.push(token)
    }
  }

  if (palabra.length) {
    palabras.push(palabra)
  }

  const lineas = []
  let linea = []
  let anchoLinea = 0

  for (const tokensPalabra of palabras) {
    const anchoPalabra = tokensPalabra.reduce(
      (total, token) => total + token.ancho,
      0
    )

    const espacio = linea.length ? fontSize * 0.32 : 0

    if (
      linea.length &&
      anchoLinea + espacio + anchoPalabra <= anchoMaximo
    ) {
      linea.push({
        tipo: 'texto',
        texto: ' ',
        ancho: espacio
      })

      linea.push(...tokensPalabra)
      anchoLinea += espacio + anchoPalabra
      continue
    }

    if (linea.length) {
      lineas.push(linea)
      linea = []
      anchoLinea = 0
    }

    // Dividir palabras demasiado largas
    for (const token of tokensPalabra) {
      if (
        linea.length &&
        anchoLinea + token.ancho > anchoMaximo
      ) {
        lineas.push(linea)
        linea = []
        anchoLinea = 0
      }

      linea.push(token)
      anchoLinea += token.ancho
    }
  }

  if (linea.length) {
    lineas.push(linea)
  }

  return lineas.length ? lineas : [[]]
}

// ======================================================
// AUTO AJUSTE DE TAMAÑO Y ALTURA
// ======================================================

function adaptarTexto(texto) {
  const anchoMaximo = WIDTH - MARGEN_X * 2
  const altoMaximo = HEIGHT - MARGEN_Y * 2

  const originales = texto
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')

  for (
    let fontSize = TAMANO_MAXIMO;
    fontSize >= TAMANO_MINIMO;
    fontSize -= 2
  ) {
    const lineas = []

    for (const original of originales) {
      const linea = original.trim()

      // Conservar saltos de línea vacíos
      if (!linea) {
        lineas.push([])
        continue
      }

      lineas.push(
        ...dividirLinea(linea, fontSize, anchoMaximo)
      )
    }

    const altoLinea = fontSize * ESPACIADO_LINEAS
    const altoTotal = lineas.length * altoLinea

    const anchoCorrecto = lineas.every(linea => {
      const ancho = linea.reduce(
        (total, token) => total + token.ancho,
        0
      )

      return ancho <= anchoMaximo
    })

    if (anchoCorrecto && altoTotal <= altoMaximo) {
      return {
        lineas,
        fontSize,
        altoLinea,
        altoTotal
      }
    }
  }

  // Último recurso para textos extremadamente largos
  const lineas = []

  for (const original of originales) {
    if (!original.trim()) {
      lineas.push([])
    } else {
      lineas.push(
        ...dividirLinea(
          original.trim(),
          TAMANO_MINIMO,
          anchoMaximo
        )
      )
    }
  }

  return {
    lineas,
    fontSize: TAMANO_MINIMO,
    altoLinea: TAMANO_MINIMO * ESPACIADO_LINEAS,
    altoTotal: lineas.length * TAMANO_MINIMO * ESPACIADO_LINEAS
  }
}

// ======================================================
// EJECUTAR FFMPEG
// ======================================================

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, {
      stdio: ['ignore', 'ignore', 'pipe']
    })

    let stderr = ''
    let finished = false

    const finish = (fn, value) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      fn(value)
    }

    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      finish(reject, new Error('Tiempo de generación agotado.'))
    }, 120000)

    proc.stderr.on('data', data => {
      stderr += data.toString()
      stderr = stderr.slice(-10000)
    })

    proc.on('error', error => finish(reject, error))

    proc.on('close', code => {
      if (code === 0) {
        finish(resolve)
      } else {
        finish(reject, new Error(stderr || 'Error de FFmpeg.'))
      }
    })
  })
}

// ======================================================
// GENERAR ANIMACIÓN
// ======================================================

async function crearAnimacion(textos) {
  const escenas = textos.filter(t => t.trim())

  if (!escenas.length) {
    throw new Error('No se proporcionó ningún texto.')
  }

  if (escenas.length > 30) {
    throw new Error('Máximo 30 escenas permitidas.')
  }

  const fonts = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf',
    '/usr/share/fonts/TTF/DejaVuSans.ttf',
    '/system/fonts/Roboto-Regular.ttf'
  ]

  const font = FONT_PATH

  if (!fsSync.existsSync(font)) {
    throw new Error('No se encontró tabarrapro.ttf junto a animado.js')
  }

  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'chucho-animado-')
  )

  try {
    const output = path.join(dir, 'animacion.mp4')

    const filtros = []
    const argumentos = [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-f', 'lavfi',
      '-i',
      `color=c=white:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${escenas.length * DURACION}`
    ]

    let indiceEmoji = 1
    let indiceTexto = 0

    // ==================================================
    // PROCESAR CADA ESCENA
    // ==================================================

    for (let i = 0; i < escenas.length; i++) {
      const ajustado = adaptarTexto(escenas[i])

      const inicio = i * DURACION
      const fin = inicio + DURACION

      const inicioY = (HEIGHT - ajustado.altoTotal) / 2

      // ==================================================
      // PROCESAR CADA LÍNEA
      // ==================================================

      for (let j = 0; j < ajustado.lineas.length; j++) {
        const linea = ajustado.lineas[j]

        const anchoLinea = linea.reduce(
          (total, token) => total + token.ancho,
          0
        )

        let x = (WIDTH - anchoLinea) / 2

        const y =
          inicioY +
          j * ajustado.altoLinea +
          (ajustado.altoLinea - ajustado.fontSize) / 2

        // Agrupar texto consecutivo
        let textoActual = ''
        let inicioTexto = x

        const agregarTexto = async () => {
          if (!textoActual) return

          const archivo = path.join(
            dir,
            `texto-${indiceTexto++}.txt`
          )

          await fs.writeFile(archivo, textoActual, 'utf8')

          const escape = value => value
            .replace(/\\/g, '\\\\\\\\')
            .replace(/:/g, '\\:')
            .replace(/'/g, "\\'")
            .replace(/,/g, '\\,')
            .replace(/\[/g, '\\[')
            .replace(/\]/g, '\\]')

          filtros.push(
            `drawtext=fontfile='${escape(font)}':` +
            `textfile='${escape(archivo)}':` +
            `expansion=none:` +
            `fontcolor=black:` +
            `fontsize=${ajustado.fontSize}:` +
            `x=${inicioTexto}:` +
            `y=${y}:` +
            `fix_bounds=1:` +
            `enable='gte(t,${inicio})*lt(t,${fin})'`
          )

          textoActual = ''
        }

        // ==============================================
        // COLOCAR TEXTO Y EMOJIS
        // ==============================================

        for (const token of linea) {
          if (token.tipo === 'emoji') {
            await agregarTexto()

            const tamanoEmoji = Math.round(
              ajustado.fontSize * 1.15
            )

            const emojiX = Math.round(
              x + (token.ancho - tamanoEmoji) / 2
            )

            const emojiY = Math.round(
              y + (ajustado.fontSize - tamanoEmoji) / 2
            )

            const entrada = indiceEmoji++

            argumentos.push(
              '-loop', '1',
              '-framerate', String(FPS),
              '-i', token.archivo
            )

            filtros.push(
              `[${entrada}:v]scale=${tamanoEmoji}:${tamanoEmoji}:` +
              `format=rgba[emoji${entrada}]`
            )

            filtros.push(
              `[${filtros.length ? 'video' + (entrada - 1) : '0:v'}]` +
              `[emoji${entrada}]overlay=${emojiX}:${emojiY}:` +
              `eof_action=pass:enable='gte(t,${inicio})*lt(t,${fin})'` +
              `[video${entrada}]`
            )

            x += token.ancho

            if (entrada === 1) {
              // La primera entrada de video se prepara antes
              // de aplicar el siguiente filtro.
            }

            continue
          }

          if (!textoActual) {
            inicioTexto = x
          }

          textoActual += token.texto
          x += token.ancho
        }

        await agregarTexto()
      }
    }

    // ==================================================
    // CONSTRUIR CADENA DE FILTROS
    // ==================================================

    const filtrosTexto = []
    const filtrosEmoji = []

    for (const filtro of filtros) {
      if (filtro.startsWith('[')) {
        filtrosEmoji.push(filtro)
      } else {
        filtrosTexto.push(filtro)
      }
    }

    let cadena = '[0:v]'

    if (filtrosTexto.length) {
      cadena += filtrosTexto.join(',')
    }

    let etiquetaActual = 'base'

    if (filtrosTexto.length) {
      cadena += '[base]'
    }

    let numeroOverlay = 0

    for (const filtro of filtrosEmoji) {
      const siguiente = `resultado${numeroOverlay}`

      cadena += ';' + filtro.replace(
        /\[video(\d+)\]/g,
        (_, numero) => `[${numero === '0' ? etiquetaActual : `video${numero}`}]`
      )

      etiquetaActual = siguiente
      numeroOverlay++
    }

    // Sin overlays, usar el video base
    if (!filtrosEmoji.length) {
      if (!filtrosTexto.length) {
        cadena += 'null[final]'
      } else {
        cadena += ''
      }
    }

    await runFFmpeg([
      ...argumentos,
      '-filter_complex',
      cadena,
      '-map',
      filtrosEmoji.length
        ? `[video${indiceEmoji - 1}]`
        : filtrosTexto.length
          ? '[base]'
          : '[final]',
      '-an',
      '-t', String(escenas.length * DURACION),
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      output
    ])

    return await fs.readFile(output)

  } finally {
    await fs.rm(dir, {
      recursive: true,
      force: true
    }).catch(() => {})
  }
}

// ======================================================
// GET /textoanimado?texto=
// ======================================================

router.get(/.*/, async (req, res) => {
  try {
    let textos

    // Aceptar texto mediante parámetro ?texto=
    if (typeof req.query.texto === 'string') {
      textos = req.query.texto
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .split('\n')
    } else {
      // Compatibilidad con la ruta anterior por segmentos
      textos = req.path
        .split('/')
        .filter(Boolean)
        .map(texto => decodeURIComponent(texto))
    }

    if (!textos.length || !textos.some(t => t.trim())) {
      return res.status(400).json({
        error: 'Debes proporcionar un texto.'
      })
    }

    const video = await crearAnimacion(textos)

    res.set({
      'Content-Type': 'video/mp4',
      'Content-Length': video.length,
      'Content-Disposition': 'inline; filename="animacion.mp4"',
      'Cache-Control': 'no-store'
    })

    res.send(video)

  } catch (error) {
    console.error('[ANIMADO]', error)

    res.status(500).json({
      error: error.message || 'Error al generar animación.'
    })
  }
})

module.exports = router
        
