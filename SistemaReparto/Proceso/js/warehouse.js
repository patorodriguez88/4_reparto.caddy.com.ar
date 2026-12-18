// Warehouse: ir a warehouse.html
function borrarEscaneoBase(base, callback) {
  const t = db.transaction(["scanned", "expected", "bases_done"], "readwrite");
  const scanned = t.objectStore("scanned");
  const expected = t.objectStore("expected");
  const basesDone = t.objectStore("bases_done");

  // 1) borrar en scanned todos los registros de esa base (solo entregas)
  scanned.openCursor().onsuccess = function (e) {
    const c = e.target.result;
    if (c) {
      const v = c.value;
      const b = v.base || (v.code ? v.code.split("_")[0] : "");
      const ret = Number(v.retirado ?? 1);
      if (b === base && ret === 1) {
        c.delete();
      }
      c.continue();
      return;
    }

    // 2) revertir expected: todo lo de esa base vuelve a "pendiente" (excepto alias)
    expected.openCursor().onsuccess = function (e2) {
      const c2 = e2.target.result;
      if (c2) {
        const v2 = c2.value;
        const b2 = v2.base || (v2.code ? v2.code.split("_")[0] : "");
        const ret2 = Number(v2.retirado ?? 1);

        if (b2 === base && ret2 === 1) {
          v2.estado = "pendiente";
          expected.put(v2);
        }
        c2.continue();
        return;
      }

      // 3) base ya no está completa -> la saco de bases_done
      try {
        basesDone.delete(base);
      } catch (e) {}
    };
  };

  t.oncomplete = function () {
    if (typeof callback === "function") callback(true);
  };
  t.onerror = function () {
    console.error("borrarEscaneoBase error:", t.error);
    if (typeof callback === "function") callback(false);
  };
}

$(document).on("click", '.app-bottomnav .nav-item[data-action="warehouse"]', function (e) {
  e.preventDefault();
  window.location.href = "warehouse.html?b=20260906c";
});
// puente simple: botón salir dentro de Cuenta
$(document).on("click", "#btnCuentaSalir", function () {
  $("#salir").trigger("click");
});
$(document).on("click", "#wh-salir", function (e) {
  e.preventDefault();

  $.ajax({
    data: { Salir: 1 },
    type: "POST",
    url: "../../SistemaReparto/Conexion/admision.php",
    success: function () {
      window.location.href = "hdr.html?b=20260906c";
    },
    error: function (xhr) {
      console.error("Error cerrar sesión:", xhr.responseText);
      Swal.fire({
        icon: "error",
        title: "Error",
        text: "No se pudo cerrar sesión.",
      });
    },
  });
});
let whSinOrdenAvisado = false;

// Con la pantalla abierta también se revisa cada 1 minuto si cambió la orden (antes solo al
// abrir o al volver a la app, y el chofer seguía escaneando contra la lista anterior).
setInterval(function () {
  if (document.visibilityState !== "visible") return;
  try {
    cargarHeaderWarehouse();
  } catch (e) {}
}, 60 * 1000);

let renderRunning = false;
let renderQueued = false;
let __allScannedToastShown = false;

function cargarHeaderWarehouse() {
  return $.ajax({
    url: "Proceso/php/funciones.php",
    type: "POST",
    dataType: "json",
    data: { Datos: 1 },
  })
    .done(function (jsonData) {
      // Sin orden Cargada (la cerraron y todavía no le cargaron otra): no hay nada que
      // escanear; vuelve a Recorrido, que muestra "Sin orden cargada" sin cerrar la sesión.
      if (jsonData && jsonData.success == 2) {
        if (!whSinOrdenAvisado) {
          whSinOrdenAvisado = true;
          saModal("info", "Sin orden cargada", "No tenés ningún recorrido cargado. Cuando te carguen la orden, la vas a ver en Recorrido.");
          setTimeout(function () {
            window.location.href = "hdr.html?b=20260906c";
          }, 2500);
        }
        return;
      }
      if (jsonData && jsonData.success == 1) {
        // Servicios que le sumaron con la pantalla abierta (avisos.js): sonido, vibración, cartel y campanita.
        if (typeof detectarServiciosNuevos === "function") detectarServiciosNuevos(jsonData, false);
        $("#hdr-header").html(`H: ${jsonData.NOrden} R: ${jsonData.Recorrido}`);
        $("#badge-total").html(jsonData.Total);
        $("#badge-sinentregar").html(jsonData.Abiertos);
        $("#badge-entregados").html(jsonData.Cerrados);
        // Override de escaneo del recorrido (Logistica.OmitirControlEscaneo):
        // si está prendido, se puede confirmar la carga aunque falten bultos
        // por escanear (chofer en la calle, lector roto, etc.).
        window.omitirEscaneo = String(jsonData.OmitirEscaneo) === "1";
        if (typeof actualizarHUD === "function" && db) {
          try {
            actualizarHUD(1);
          } catch (e) {}
        }

        // FIX (2026-09-22, reportado: mismo teléfono, login con Sánchez
        // (R.1478) y después con Oriana (R.1384) - la "CARGA DEL
        // RECORRIDO" siguió mostrando 1478 varios minutos): el IndexedDB
        // es por navegador, no por sesión/usuario, así que al cambiar de
        // chofer en el mismo dispositivo el render instantáneo de más
        // abajo (pensado para no hacer esperar red en el caso normal)
        // mostraba la lista del chofer ANTERIOR hasta que la validación de
        // hash en segundo plano (otro viaje de red aparte) la pisara. Acá
        // ya tenemos el Recorrido real y fresco del servidor - si no
        // coincide con lo que hay cacheado, se descarta la caché YA, sin
        // esperar ese segundo round-trip.
        if (db) {
          try {
            // También la ORDEN (2026-11-11): una segunda salida del mismo recorrido trae
            // otra orden y otro escaneo; antes no se detectaba y quedaba la lista anterior.
            const metaStore = tx("meta");
            const reqRecorridoLocal = metaStore.get("recorrido");
            const reqOrdenLocal = metaStore.get("orden");
            reqOrdenLocal.onsuccess = function () {
              const recorridoLocal = reqRecorridoLocal.result ? String(reqRecorridoLocal.result.value) : "";
              const ordenLocal = reqOrdenLocal.result ? String(reqOrdenLocal.result.value) : "";
              const recorridoServidor = String(jsonData.Recorrido || "");
              const ordenServidor = String(jsonData.NOrden || "");
              const cambioRecorrido = recorridoLocal !== "" && recorridoServidor !== "" && recorridoLocal !== recorridoServidor;
              const cambioOrden = ordenLocal !== "" && ordenServidor !== "" && ordenLocal !== ordenServidor;
              if (cambioRecorrido || cambioOrden) {
                console.log("🔁 Cambió la orden/recorrido → recargando la lista de una");
                if (cambioOrden && !cambioRecorrido) {
                  saToast("info", `Nueva orden cargada (H${ordenServidor}). Actualizando la lista…`, 2500);
                }
                cargarLista();
              }
            };
          } catch (e) {}
        }
      } else {
        console.warn("Header Datos no OK:", jsonData);
      }
    })
    .fail(function (xhr) {
      console.warn("No se pudo cargar header:", xhr.status, xhr.responseText);
      if (manejar401(xhr)) return;
    });
}
function marcarEnTransitoBackend(done) {
  $.ajax({
    url: "Proceso/php/warehouse.php",
    type: "POST",
    dataType: "json",
    data: { PuedeSalir: 1 }, // o EnTransito:1 (como prefieras)
    success: function (res) {
      if (res && res.success == 1) {
        done(true, res);
      } else {
        done(false, res || { error: "Respuesta inválida" });
      }
    },
    error: function (xhr) {
      if (manejar401(xhr)) return;
      done(false, {
        error: "Error de conexión",
        detail: xhr.responseText || "",
      });
    },
  });
}

function safeRenderScanned() {
  if (renderRunning) {
    renderQueued = true;
    return;
  }
  renderRunning = true;

  // llamamos al render real
  renderScanned(() => {
    renderRunning = false;
    if (renderQueued) {
      renderQueued = false;
      safeRenderScanned();
    }
  });
}
// ------------------------------
// SweetAlert2 helpers (reemplazo de alert())
// ------------------------------
function saAvailable() {
  return typeof window !== "undefined" && typeof window.Swal !== "undefined";
}

function saToast(icon, title, timer = 1100) {
  if (!saAvailable()) {
    // fallback
    try {
      console.log(`[${icon}] ${title}`);
    } catch (e) {}
    return;
  }

  Swal.fire({
    toast: true,
    position: "top",
    icon: icon,
    title: title,
    showConfirmButton: false,
    timer: timer,
    timerProgressBar: true,
  });
}

function saModal(icon, title, text = "", timer = null) {
  if (!saAvailable()) {
    // fallback
    alert(text ? `${title}\n${text}` : title);
    return;
  }

  const opts = {
    icon,
    title,
    text,
    confirmButtonText: "OK",
  };

  if (timer) {
    opts.showConfirmButton = false;
    opts.timer = timer;
    opts.timerProgressBar = true;
  }

  Swal.fire(opts);
}
// Reportado (Oriana, colectas centro): al abrir Warehouse con la lista
// vieja todavía en el teléfono (IndexedDB), se veía YA el contador viejo
// (ej. "0/23" de un recorrido anterior) y el repartidor arrancaba a
// escanear de una - cargarLista() recién estaba pisando esa lista en
// segundo plano (red + limpiar/reescribir IndexedDB, varios segundos con
// 20-60 bultos en un teléfono de gama baja), así que los códigos del
// recorrido de HOY todavía "No pertenecen al recorrido" hasta que
// terminara. Nada avisaba que había una actualización en curso.
// Se bloquea puntualmente el botón de escanear (con el mismo modal +
// spinner que ya usa el resto de la app, funciones_hdr.js) mientras
// cargarLista() está corriendo - PERO sólo ahí: si el cache ya está
// vigente (el caso de la enorme mayoría de las aperturas) no se agrega
// ninguna espera, sigue siendo instantáneo.
function bloquearScanPorActualizacion(bloquear) {
  $("#btn-scan").prop("disabled", !!bloquear);
  if (bloquear) {
    $("#info-alert-modal-header").html("Actualizando tu recorrido…");
    $("#info-alert-body").html("Aguardá unos segundos antes de escanear - estamos trayendo tu lista de bultos actualizada.");
    $("#info-alert-modal").modal({ backdrop: "static", keyboard: false });
    $("#info-alert-modal").modal("show");
  } else {
    cerrarModalActualizando();
  }
}

// FIX (23/11/2026, rec 1314, orden 17813): el modal "Actualizando tu recorrido…" quedaba arriba para
// siempre aunque la lista ya se había cargado (el contador mostraba 2/3 detrás). Bootstrap 5 IGNORA
// modal("hide") si llega mientras el modal todavía está en la animación de apertura, y para ese
// momento cargarLista() ya había cancelado el desbloqueo de seguridad de 20 s. Pasa cuando la lista
// vuelve rápido o cuando dos cargas se pisan al abrir Warehouse. Ahora: si está abriendo, se cierra
// apenas termina de abrir; y si igual quedó visible, se saca a mano (modal, fondo y bloqueo del body).
function cerrarModalActualizando() {
  const $m = $("#info-alert-modal");
  $m.one("shown.bs.modal", function () {
    if (!cargaListaEnCurso) $m.modal("hide");
  });
  $m.modal("hide");
  setTimeout(function () {
    if (cargaListaEnCurso || !$m.is(":visible")) return;
    $m.removeClass("show").css("display", "none").attr("aria-hidden", "true").removeAttr("aria-modal role");
    $(".modal-backdrop").remove();
    $("body").removeClass("modal-open").css({ overflow: "", paddingRight: "" });
  }, 800);
}

function validarCacheConBackend(done) {
  // 1) leo hash guardado
  const reqHash = tx("meta").get("hash");
  reqHash.onsuccess = function () {
    const localHash = reqHash.result ? reqHash.result.value : "";

    // 2) pido hash actual al backend (sin reescribir todo)
    $.ajax({
      url: "Proceso/php/warehouse.php",
      type: "POST",
      dataType: "json",
      data: { GetLista: 1, solo_hash: 1 },
      success: function (res) {
        if (!res || res.success !== 1) {
          if (res && (res.logged === 0 || res.reason === "NO_IDUSUARIO")) {
            window.location.href = "hdr.html?b=20260906c";
            return;
          }
          done(true);
          return;
        }
        const remoteHash = res.hash || "";
        setCargaConfirmada(res.carga_confirmada);
        done(localHash !== "" && localHash === remoteHash);
      },
      error: function (xhr) {
        if (manejar401(xhr)) return;
        done(true);
      },
    });
  };

  reqHash.onerror = function () {
    done(false);
  };
}

$(document).ready(function () {
  abrirDB(() => {
    $("#navbar").show();
    $("#topnav").show();
    cargarHeaderWarehouse();

    const reqCount = tx("expected").count();

    reqCount.onsuccess = function () {
      const expectedCount = reqCount.result || 0;

      if (expectedCount === 0) {
        console.log("🆕 expected vacío → cargando lista desde backend");
        cargarLista();
        return;
      }

      // Mostramos YA lo que hay en el teléfono (IndexedDB, sin esperar
      // viaje al servidor) - el chofer no tiene que esperar una ida y
      // vuelta de red solo para ver la lista que ya está guardada acá. La
      // validación de que el cache sigue vigente se hace después, en
      // segundo plano, y solo recarga si de verdad cambió algo del lado
      // del servidor.
      console.log("⚡ Render local inmediato (sin esperar red)");
      cargarRecorridoLocal();
      safeRenderScanned();

      validarCacheConBackend(function (okToUseCache) {
        if (!okToUseCache) {
          console.log("♻️ Cache viejo → recargando desde backend");
          cargarLista();
        }
      });
    };

    reqCount.onerror = function () {
      console.warn("No se pudo contar expected, recargando lista");
      cargarLista();
    };
  });
});

function cargarRecorridoLocal() {
  const req = tx("meta").get("recorrido");
  req.onsuccess = function () {
    if (req.result) {
      $("#wh-recorrido").text(req.result.value);
    }
  };
}
function manejar401(xhr) {
  if (xhr && xhr.status === 401) {
    window.location.href = "hdr.html?b=20260906c";
    return true;
  }
  return false;
}

let lastCode = "";
let lastTime = 0;
// ------------------------------------
// Obtener bases completadas (IndexedDB)
// ------------------------------------
function obtenerBasesDone(callback) {
  const t = db.transaction("bases_done", "readonly");
  const s = t.objectStore("bases_done");
  const bases = [];

  s.openCursor().onsuccess = function (e) {
    const c = e.target.result;
    if (!c) return callback(bases);
    bases.push(c.value.base);
    c.continue();
  };
}
function puedeSalir() {
  const t = db.transaction("expected", "readonly");
  const store = t.objectStore("expected");

  let pendientesEntrega = 0;

  store.openCursor().onsuccess = function (e) {
    const cursor = e.target.result;

    if (cursor) {
      const v = cursor.value;
      const ret = Number(v.retirado ?? 1);

      if (ret === 1 && v.estado !== "ok") pendientesEntrega++;
      cursor.continue();
      return;
    }

    console.log("pendientesEntrega:", pendientesEntrega);

    if (pendientesEntrega > 0) {
      // Con el control de escaneo desactivado para el recorrido
      // (Logistica.OmitirControlEscaneo) se puede confirmar la carga igual;
      // los bultos sin escanear quedan registrados como tales al confirmar
      // entrega más adelante.
      if (!window.omitirEscaneo) {
        saModal("warning", "Faltan entregas", "Hay ENTREGAS sin validar. No se puede salir.");
        return;
      }
      const msg = `Quedan ${pendientesEntrega} bulto(s) sin escanear. El recorrido tiene el control de escaneo desactivado. ¿Confirmar la carga igual?`;
      if (saAvailable()) {
        Swal.fire({
          icon: "warning",
          title: "Confirmar sin escanear",
          text: msg,
          showCancelButton: true,
          confirmButtonText: "Sí, confirmar",
          cancelButtonText: "Cancelar",
        }).then((r) => {
          if (r.isConfirmed) confirmarCarga();
        });
        return;
      }
      if (!confirm(msg)) return;
    }

    confirmarCarga();
  };
}

function confirmarCarga() {
  saToast("info", "Validando salida…", 900);

  // ✅ tomamos bases_done y enviamos
  obtenerBasesDone(function (basesDone) {
    console.log("Bases enviadas:", basesDone);

    $.ajax({
      url: "Proceso/php/warehouse.php",
      type: "POST",
      dataType: "json",
      data: {
        RegistrarWarehouseBatch: 1,
        bases: JSON.stringify(basesDone),
        state_id: 13,
      },
      success: function (res) {
        if (!res || res.success !== 1) {
          saModal("error", "Error", res && res.error ? res.error : "No se pudo registrar");
          return;
        }

        marcarEnTransitoBackend(function (ok2, r2) {
          // El servidor encontró bultos del recorrido sin escanear que esta lista no tenía
          // (se los sumaron con la pantalla abierta): se recarga la lista para que los escanee.
          if (!ok2 && r2 && r2.reason === "LISTA_DESACTUALIZADA") {
            const pendientes = r2.pendientes || [];
            const codigos = pendientes.join(", ");
            const soloBolsines = pendientes.length > 0 && pendientes.every((c) => /^BOL-/i.test(c));
            const msg = soloBolsines
              ? `Falta escanear el bolsín interno: ${codigos}. Escanealo y volvé a confirmar la carga.`
              : `Te sumaron envíos al recorrido que todavía no escaneaste${codigos ? ": " + codigos : ""}. Actualizamos tu lista: escanealos y volvé a confirmar la carga.`;
            if (saAvailable()) {
              Swal.fire({ icon: "warning", title: "Faltan bultos por escanear", text: msg, confirmButtonText: "Actualizar lista" }).then(() => cargarLista());
            } else {
              alert(msg);
              cargarLista();
            }
            return;
          }
          if (!ok2 && r2 && r2.reason === "SIN_BOLSIN") {
            saModal("warning", "Falta el bolsín", r2.error);
            return;
          }
          if (!ok2) {
            saModal("error", "Error", r2.error || "No se pudo registrar En Tránsito");
            return;
          }

          setCargaConfirmada(1);
          saModal("success", "Listo", "Carga confirmada correctamente");
        });
      },
      error: function (xhr) {
        if (manejar401(xhr)) return;
        saModal("error", "Error", "No se pudo conectar con el servidor");
      },
    });
  });
}
// Escaneos hechos en este celular y todavía no confirmados (18/12/2026). Viven solo acá hasta "Confirmar
// carga": si operaciones agregaba o sacaba un paquete del recorrido, el hash cambiaba, cargarLista()
// limpiaba todo y el chofer tenía que volver a escanear el recorrido entero. Ahora se guardan antes de
// limpiar y se vuelven a aplicar sobre la lista nueva (solo para los bultos que siguen en el recorrido).
function leerEscaneosLocales(callback) {
  const snap = { okCodes: {}, scanned: [], basesDone: {}, orden: null, recorrido: null };
  let t;
  try {
    t = db.transaction(["expected", "scanned", "bases_done", "meta"], "readonly");
  } catch (e) {
    return callback(snap);
  }
  t.objectStore("expected").openCursor().onsuccess = function (e) {
    const c = e.target.result;
    if (!c) return;
    // solo lo escaneado acá: lo que el servidor ya tiene (ya_escaneado) vuelve igual con la lista nueva
    if (c.value.estado === "ok" && Number(c.value.ya_escaneado) !== 1) snap.okCodes[c.value.code] = 1;
    c.continue();
  };
  t.objectStore("scanned").openCursor().onsuccess = function (e) {
    const c = e.target.result;
    if (!c) return;
    snap.scanned.push(c.value);
    c.continue();
  };
  t.objectStore("bases_done").openCursor().onsuccess = function (e) {
    const c = e.target.result;
    if (!c) return;
    snap.basesDone[c.value.base] = c.value;
    c.continue();
  };
  const meta = t.objectStore("meta");
  meta.get("orden").onsuccess = function (e) {
    snap.orden = e.target.result ? String(e.target.result.value || "") : null;
  };
  meta.get("recorrido").onsuccess = function (e) {
    snap.recorrido = e.target.result ? String(e.target.result.value || "") : null;
  };
  t.oncomplete = () => callback(snap);
  t.onerror = () => callback({ okCodes: {}, scanned: [], basesDone: {}, orden: null, recorrido: null });
}

function limpiarDB(callback, onError) {
  const t1 = db.transaction(["expected", "scanned", "bases_done"], "readwrite");
  t1.objectStore("expected").clear();
  t1.objectStore("scanned").clear();
  t1.objectStore("bases_done").clear();
  t1.oncomplete = () => callback();
  // FIX (2026-09-22, reportado por Sánchez - recorrido 1470, colecta
  // VENEX): esta transacción solo tenía oncomplete, nunca onerror - si
  // fallaba/abortaba (quota, conflicto de versión, lo que sea en un
  // teléfono de gama baja), el callback nunca se llamaba y el modal de
  // "Actualizando tu recorrido..." que lo bloquea en cargarLista() quedaba
  // trabado para siempre, sin ningún aviso ni forma de reintentar.
  t1.onerror = () => {
    console.error("Error limpiando IndexedDB", t1.error);
    if (onError) onError(t1.error);
  };
}

function guardarBulto(code, base, retirado) {
  const tx = db.transaction("expected", "readwrite");
  const store = tx.objectStore("expected");

  store.put({
    code: code,
    base: base,
    estado: "pendiente",
    retirado: retirado, // 👈 0=RETIRO, 1=ENTREGA
  });
}
// Una sola carga a la vez: al abrir Warehouse con una orden nueva la pedían dos caminos juntos
// (validarCacheConBackend y cargarHeaderWarehouse) y las dos limpiaban y reescribían IndexedDB.
// La que ya está en curso trae la lista actual del servidor, así que la segunda no hace falta.
let cargaListaEnCurso = false;
function cargarLista() {
  if (cargaListaEnCurso) {
    console.log("cargarLista: ya hay una carga en curso, no se repite");
    return;
  }
  cargaListaEnCurso = true;
  bloquearScanPorActualizacion(true);

  // FIX (2026-09-22, reportado por Sánchez - recorrido 1470, colecta
  // VENEX): el modal de "Actualizando tu recorrido..." se queda trabado
  // para siempre si CUALQUIER paso de la carga (el ajax, limpiarDB, o la
  // transacción de IndexedDB de más abajo) no llega a completarse ni a
  // disparar su propio error - ya tapado el caso puntual de limpiarDB sin
  // onerror, pero como red de seguridad general (para que nunca más un
  // repartidor quede bloqueado sin poder escanear pase lo que pase) se
  // fuerza el desbloqueo a los 20s si para entonces segue trabado.
  let listoCargarLista = false;
  const desbloqueoDeSeguridad = setTimeout(() => {
    if (listoCargarLista) return;
    cargaListaEnCurso = false;
    bloquearScanPorActualizacion(false);
    saModal(
      "error",
      "No se pudo actualizar",
      "Tardó demasiado en traer tu recorrido. Volvé a intentar - si sigue igual, avisá a la oficina."
    );
  }, 20000);
  function terminarCargarLista() {
    listoCargarLista = true;
    cargaListaEnCurso = false;
    clearTimeout(desbloqueoDeSeguridad);
  }

  $.ajax({
    url: "Proceso/php/warehouse.php",
    type: "POST",
    dataType: "json",
    data: { GetLista: 1 },
    success: function (res) {
      if (res.success !== 1) {
        terminarCargarLista();
        bloquearScanPorActualizacion(false);
        saModal("error", "Error", res.error || "Error cargando lista");
        return;
      }

      $("#wh-recorrido").text(res.recorrido);
      window.cargaConfirmada = Number(res.carga_confirmada) === 1;

      leerEscaneosLocales((snap) => {
      // Se conservan los escaneos locales solo si es la MISMA salida (mismo recorrido y orden): una orden
      // nueva del mismo recorrido arranca de cero, como siempre.
      const mismaSalida =
        snap.recorrido !== null &&
        String(snap.recorrido) === String(res.recorrido) &&
        String(snap.orden || "") === String(res.orden || "");
      const okPrevios = mismaSalida ? snap.okCodes : {};
      let restaurados = 0;
      limpiarDB(() => {
        // ✅ UNA sola transacción para todo
        const t = db.transaction(["expected", "meta", "scanned", "bases_done"], "readwrite");
        const expected = t.objectStore("expected");
        const meta = t.objectStore("meta");
        const scannedStore = t.objectStore("scanned");
        const basesDoneStore = t.objectStore("bases_done");
        const codigosNuevos = {}; // code -> {base, ok}

        let totalEntregas = 0;

        // ✅ ACÁ adentro va el forEach (NO afuera)
        res.items.forEach((item) => {
          const bultos = parseInt(item.bultos, 10) || 1;
          const retirado = Number(item.retirado); // 0 o 1
          const codigoSeguimiento = String(item.base ?? "").trim();
          if (!codigoSeguimiento) return;
          // MELI solo pisa envíos de 1 bulto (así llega shipments_id de TransClientes) -
          // en múltiples bultos cada _n es un registro propio sin este campo.
          const meliId = bultos === 1 ? String(item.meli_id ?? "").trim() || null : null;

          // Bultos que YA tienen un escaneo real (lector / warehouse) o
          // confirmación de MercadoLibre entran directo en verde: el operador
          // los ve pero no los tiene que volver a pasar por el lector. El
          // resto arranca "pendiente" y hay que escanearlo en WePoint.
          const yaEscaneado = Number(item.ya_escaneado) === 1;
          const estadoBase = yaEscaneado ? "ok" : "pendiente";
          // escaneado acá antes del cambio en el recorrido -> sigue escaneado
          const estadoDe = (code) => (estadoBase === "pendiente" && okPrevios[code] ? "ok" : estadoBase);
          const escaneoVia = String(item.escaneo_via ?? "");
          const esColecta = Number(item.es_colecta) === 1 ? 1 : 0;
          const esBolsin = Number(item.es_bolsin) === 1 ? 1 : 0; // bolsín de facturas (BOL-0001)
          const proveedor = String(item.proveedor ?? "").trim(); // nº de pedido del cliente (etiqueta propia)

          // 1) Normal (por CodigoSeguimiento)
          if (bultos === 1) {
            const est1 = estadoDe(codigoSeguimiento);
            if (est1 === "ok" && estadoBase === "pendiente") restaurados++;
            codigosNuevos[codigoSeguimiento] = { base: codigoSeguimiento, ok: est1 === "ok", retirado: retirado };
            expected.put({
              code: codigoSeguimiento,
              base: codigoSeguimiento,
              estado: est1,
              retirado: retirado,
              codigoSeguimiento: codigoSeguimiento,
              meli_id: meliId,
              ya_escaneado: yaEscaneado ? 1 : 0,
              escaneo_via: escaneoVia,
              es_colecta: esColecta,
              es_bolsin: esBolsin,
              proveedor: proveedor,
            });
          } else {
            for (let i = 1; i <= bultos; i++) {
              const codeN = `${codigoSeguimiento}_${i}`;
              const estN = estadoDe(codeN);
              if (estN === "ok" && estadoBase === "pendiente") restaurados++;
              codigosNuevos[codeN] = { base: codigoSeguimiento, ok: estN === "ok", retirado: retirado };
              expected.put({
                code: codeN,
                base: codigoSeguimiento,
                estado: estN,
                retirado: retirado,
                codigoSeguimiento: codigoSeguimiento,
                meli_id: null,
                ya_escaneado: yaEscaneado ? 1 : 0,
                escaneo_via: escaneoVia,
                es_colecta: esColecta,
                proveedor: proveedor,
              });
            }
          }

          if (retirado === 1) totalEntregas += bultos;
        });

        // Escaneos locales de bultos que siguen en el recorrido: vuelven a "scanned" y, si el envío
        // quedó completo, a "bases_done" (es lo que se manda al confirmar la carga).
        if (mismaSalida) {
          snap.scanned.forEach((ev) => {
            if (ev && ev.code && codigosNuevos[ev.code]) scannedStore.put(ev);
          });
          const porBase = {};
          Object.keys(codigosNuevos).forEach((code) => {
            const c = codigosNuevos[code];
            if (Number(c.retirado) !== 1) return;
            if (!porBase[c.base]) porBase[c.base] = true;
            if (!c.ok) porBase[c.base] = false;
          });
          Object.keys(snap.basesDone).forEach((base) => {
            if (porBase[base] === true) basesDoneStore.put(snap.basesDone[base]);
          });
        }

        meta.put({ key: "recorrido", value: res.recorrido });
        meta.put({ key: "orden", value: res.orden ? String(res.orden) : "" });
        meta.put({ key: "total", value: totalEntregas });
        meta.put({ key: "hash", value: res.hash });

        t.oncomplete = function () {
          terminarCargarLista();
          bloquearScanPorActualizacion(false);
          cargarRecorridoLocal();
          actualizarHUD(1);
          safeRenderScanned();
          saToast(
            "success",
            restaurados > 0
              ? `Recorrido actualizado: se mantuvieron ${restaurados} bultos ya escaneados`
              : `Lista cargada: ${totalEntregas} entregas`,
            restaurados > 0 ? 2500 : 1200
          );
        };

        t.onerror = function () {
          terminarCargarLista();
          bloquearScanPorActualizacion(false);
          console.error("Error guardando expected/meta", t.error);
          saToast("error", "Error guardando en IndexedDB", 1600);
        };
      }, (err) => {
        // onError de limpiarDB
        terminarCargarLista();
        bloquearScanPorActualizacion(false);
        saToast("error", "Error limpiando datos locales", 1600);
      });
      });
    },
    error: function (xhr) {
      terminarCargarLista();
      bloquearScanPorActualizacion(false);
      if (manejar401(xhr)) return;
      console.error(xhr.responseText);
      saToast("error", "Error de conexión cargando lista", 1600);
    },
  });
}

function renderDesdeDB(totalEsperados) {
  $("#wh-lista").html("");

  const tx = db.transaction("expected", "readonly");
  const store = tx.objectStore("expected");

  let ok = 0;

  store.openCursor().onsuccess = function (e) {
    const cursor = e.target.result;
    if (cursor) {
      const item = cursor.value;

      let icon = "⬜";
      if (item.estado === "ok") {
        icon = "🟢";
        ok++;
      }

      $("#wh-lista").append(`
        <li class="list-group-item" data-code="${item.code}">
          ${icon} ${item.code}
        </li>
      `);

      cursor.continue();
    } else {
      $("#wh-esperados").text(totalEsperados);
      $("#wh-ok").text(ok);
      $("#wh-faltantes").text(totalEsperados - ok);
    }
  };
}

function agregarBulto(codigo) {
  $("#wh-lista").append(`
    <li class="list-group-item" data-code="${codigo}">
      ⬜ ${codigo}
    </li>
  `);
}
//BOTON CONFIRMAR
$("#btn-confirmar").click(function () {
  console.log("CLICK confirmar");

  puedeSalir();
});

function irAScan() {
  window.location.href = "scan.html";
}
function getTotal(callback) {
  const req = tx("meta").get("total");
  req.onsuccess = () => callback(req.result ? req.result.value : 0);
}

function contarScanned(callback) {
  const req = tx("scanned").count();
  req.onsuccess = () => callback(req.result || 0);
}
// Pinta el HUD (contador, barra, botón) a partir de un total/ok YA
// calculados - no toca IndexedDB. Separado de actualizarHUD() para que
// renderScanned() (que igual recorre "expected" entero para armar la
// lista) no tenga que hacer un SEGUNDO recorrido completo solo para el HUD.
function pintarHUD(total, ok) {
  const faltantes = Math.max(total - ok, 0);
  const completo = faltantes === 0 && total > 0;

  $("#wh-esperados").text(total);
  $("#wh-esperados-lbl").text(total);
  $("#wh-ok").text(ok);
  $("#wh-faltantes").text(faltantes);

  // barra + label del hero
  const pct = total > 0 ? Math.round((ok / total) * 100) : 0;
  $("#wh-bar").css("width", pct + "%");
  $("#wh-lbl")
    .toggleClass("done", completo)
    .html(completo ? "Completo" : 'Faltan <span id="wh-faltantes">' + faltantes + "</span>");

  // Con el override de escaneo prendido, el botón se habilita igual aunque
  // falten bultos (el chofer confirma desde el modal de puedeSalir()).
  const forzar = !completo && !!window.omitirEscaneo && total > 0;

  // Carga ya confirmada (23/11/2026): el botón queda apagado. Lo dice el servidor (carga_confirmada en
  // GetLista); si la oficina suma un envío vuelve a 0 y el botón se prende para confirmar de nuevo.
  if (window.cargaConfirmada && (completo || forzar)) {
    $("#btn-confirmar").prop("disabled", true).removeClass("ready").text("Carga confirmada ✓");
    $("#btn-scan").toggle(!completo);
    return;
  }

  // botón confirmar
  $("#btn-confirmar")
    .prop("disabled", !completo && !forzar)
    .toggleClass("ready", completo || forzar)
    .text(completo ? "Confirmar carga" : forzar ? "Confirmar sin escanear" : "Escaneá todos para confirmar");

  // botón de escaneo: se esconde cuando ya está todo
  $("#btn-scan").toggle(!completo);
}

function setCargaConfirmada(valor) {
  window.cargaConfirmada = Number(valor) === 1;
  if (typeof db !== "undefined" && db) actualizarHUD(1);
}

function actualizarHUD(retiradoObjetivo = 1) {
  const t = db.transaction(["expected"], "readonly");
  const store = t.objectStore("expected");

  let total = 0;
  let ok = 0;

  store.openCursor().onsuccess = function (e) {
    const cursor = e.target.result;
    if (cursor) {
      const v = cursor.value;

      const ret = Number(v.retirado);

      if (ret === retiradoObjetivo) {
        total++;
        if (v.estado === "ok") ok++;
      }
      cursor.continue();
    } else {
      pintarHUD(total, ok);
    }
  };
}

function whTrashBtn(base) {
  return `<button type="button" class="wh-trash-btn" data-base="${base}" title="Borrar escaneo" aria-label="Borrar escaneo ${base}">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
          </button>`;
}

function renderScanned(done) {
  const $whLista = $("#wh-lista"); // ✅ DEFINIDA ACÁ

  const t = db.transaction(["scanned", "expected"], "readonly");
  const scannedStore = t.objectStore("scanned");
  const expectedStore = t.objectStore("expected");

  const scannedCount = {}; // { base: n } -> bultos escaneados EN ESTA sesión
  const info = {}; // { base: { tot, ok, pre, via } }

  // 1) leo SCANNED -> SOLO ENTREGAS (retirado=1)
  scannedStore.openCursor().onsuccess = function (e) {
    const cursor = e.target.result;
    if (cursor) {
      const v = cursor.value;
      const base = v.base || (v.code ? v.code.split("_")[0] : "");
      const ret = Number(v.retirado ?? 1);

      if (base && ret === 1) scannedCount[base] = (scannedCount[base] || 0) + 1;

      cursor.continue();
      return;
    }

    // 2) leo EXPECTED -> total por base + si viene pre-escaneado (ML / colecta)
    // totalHud/okHud replican EXACTO el criterio que tenía actualizarHUD(1)
    // (sin excluir "alias"), para no cambiar los números del HUD de paso -
    // info[] sí excluye alias porque es solo para la lista visual.
    let totalHud = 0;
    let okHud = 0;

    expectedStore.openCursor().onsuccess = function (e2) {
      const c2 = e2.target.result;
      if (c2) {
        const v = c2.value;
        const base = v.base || (v.code ? v.code.split("_")[0] : "");
        const ret = Number(v.retirado);

        if (ret === 1) {
          totalHud++;
          if (v.estado === "ok") okHud++;
        }

        if (base && ret === 1 && v.estado !== "alias") {
          if (!info[base]) info[base] = { tot: 0, ok: 0, pre: false, via: "", viaRaw: "", bolsin: Number(v.es_bolsin) === 1 };
          info[base].tot++;
          if (v.estado === "ok") info[base].ok++;
          if (Number(v.ya_escaneado) === 1) {
            info[base].pre = true;
            if (!info[base].via) info[base].via = String(v.escaneo_via || "");
          }
          // A diferencia de "via" (solo se llena si ya_escaneado=1, o sea
          // MANUAL/ML), esto guarda el escaneo_via CRUDO aunque no alcance
          // para el gate — sirve para avisarle al operador "ya lo retiró un
          // chofer" en vez de un genérico "falta escanear" en items RETIRO.
          if (!info[base].viaRaw) info[base].viaRaw = String(v.escaneo_via || "");
        }
        c2.continue();
        return;
      }

      // 3) ✅ render de TODAS las bases de entrega del recorrido (no solo las
      //    escaneadas): el operador tiene que ver las 19, cuáles ya vienen
      //    resueltas (ML / colecta) y cuáles le faltan escanear en WePoint.
      const bases = Object.keys(info).sort();

      // Arma TODO el HTML en memoria y recién al final lo pinta de una sola
      // vez (1 reflow) en vez de un $.append() por fila (1 reflow por fila -
      // con 40-60 bultos eso se nota, sobre todo en un teléfono de gama
      // media). Tambien evita el $whLista.empty() previo por separado.
      const filas = [];

      bases.forEach((base) => {
        const it = info[base];
        const scanNow = scannedCount[base] || 0;
        const completo = it.tot > 0 && it.ok >= it.tot;
        const preSolo = completo && scanNow === 0 && it.pre; // verde por ML/colecta, sin re-escaneo

        let rowCls, stIcon, extra;

        if (preSolo) {
          rowCls = "ok pre";
          stIcon = "✓";
          extra = `<span class="rp-mb">${it.via === "ML" ? "MELI" : it.bolsin ? "BOLSÍN CARGADO" : "YA ESCANEADO"}</span>`;
        } else if (completo) {
          rowCls = "ok";
          stIcon = "✓";
          extra = (it.tot > 1 ? `<span class="rp-mb rp-num">${scanNow}/${it.tot}</span>` : "") + whTrashBtn(base);
        } else if (scanNow > 0 || it.ok > 0) {
          rowCls = "partial";
          stIcon = "";
          extra = `<span class="rp-mb rp-num">${Math.max(scanNow, it.ok)}/${it.tot}</span>` + whTrashBtn(base);
        } else {
          rowCls = "pending";
          stIcon = "";
          // Retirado por un chofer en el cliente pero SIN escaneo de
          // depósito todavía: no cuenta como escaneado (ver comentario en
          // warehouse.php), pero avisamos igual para que no parezca que a
          // este bulto nunca lo tocó nadie.
          const leyenda = it.bolsin ? "bolsín interno" : it.viaRaw === "RETIRO" ? "retirado, falta depósito" : "falta escanear";
          extra =
            (it.tot > 1 ? `<span class="rp-mb rp-num">0/${it.tot}</span>` : "") +
            `<span class="rp-who">${leyenda}</span>`;
        }

        filas.push(`
        <li class="rp-wh-row ${rowCls}">
          <span class="rp-st">${stIcon}</span>
          <span class="rp-code rp-num">${base}</span>
          ${extra}
        </li>
      `);
      });

      $whLista.html(filas.join(""));

      // HUD con los totales que ya calculamos arriba (sin recorrer
      // "expected" de nuevo).
      pintarHUD(totalHud, okHud);

      if (typeof done === "function") done();
    };
  };
}

window.addEventListener("pageshow", function () {
  // cuando vuelvo desde scan.html
  try {
    cargarHeaderWarehouse();
    cargarRecorridoLocal();
    safeRenderScanned(); // 👈 NO llames renderScanned directo
  } catch (e) {}
});

// Al volver a la app (cambiar de pestaña, desbloquear el teléfono) refrescamos
// el header: así el toggle de "omitir escaneo" que prende la oficina se aplica
// sin recargar.
document.addEventListener("visibilitychange", function () {
  if (document.visibilityState !== "visible") return;
  try {
    cargarHeaderWarehouse();
    safeRenderScanned();
  } catch (e) {}
});

$("#mi_recorrido").on("click", function (e) {
  e.preventDefault();

  const t = db.transaction("expected", "readonly");
  const store = t.objectStore("expected");

  let pendientesEntrega = 0;

  store.openCursor().onsuccess = function (ev) {
    const cursor = ev.target.result;
    if (cursor) {
      const v = cursor.value;
      const ret = v.retirado ?? 1;

      // ✅ SOLO ENTREGAS bloquean
      if (ret === 1 && v.estado === "pendiente") {
        pendientesEntrega++;
      }

      cursor.continue();
      return;
    }

    if (pendientesEntrega > 0 && !window.omitirEscaneo) {
      saModal("warning", "Todavía faltan", `Todavía hay ${pendientesEntrega} ENTREGAS sin escanear.`);
      return;
    }

    // Todo validado (o el recorrido tiene el control de escaneo desactivado)
    // → volvemos a HDR
    saToast("success", "Volviendo a HDR…", 900);
    window.location.href = "hdr.html?b=20260906c";
  };
});
$(document).on("click", ".wh-trash-btn", function () {
  const base = $(this).data("base");
  if (!base) return;

  // Confirmación (opcional)
  if (typeof Swal !== "undefined") {
    Swal.fire({
      icon: "warning",
      title: "Borrar escaneo",
      text: `¿Querés borrar el escaneo de ${base}?`,
      showCancelButton: true,
      confirmButtonText: "Sí, borrar",
      cancelButtonText: "Cancelar",
    }).then((r) => {
      if (!r.isConfirmed) return;
      borrarEscaneoBase(base, () => {
        safeRenderScanned();
        actualizarHUD(1);
        saToast("success", "Escaneo borrado", 900);
      });
    });
  } else {
    borrarEscaneoBase(base, () => {
      safeRenderScanned();
      actualizarHUD(1);
      mostrarToast("Escaneo borrado");
    });
  }
});
(function initSwipeToDelete() {
  let startX = 0;
  let current = null;
  let moved = false;

  // cerrar otros abiertos
  function closeAll(except) {
    document.querySelectorAll(".wh-swipe.open").forEach((el) => {
      if (except && el === except) return;
      el.classList.remove("open");
    });
  }

  document.addEventListener("pointerdown", function (e) {
    const row = e.target.closest(".wh-swipe");
    if (!row) return;

    closeAll(row);

    startX = e.clientX;
    current = row;
    moved = false;
  });

  document.addEventListener("pointermove", function (e) {
    if (!current) return;

    const dx = e.clientX - startX;
    if (Math.abs(dx) < 8) return;

    moved = true;

    // swipe izquierda
    if (dx < -30) current.classList.add("open");
    // swipe derecha
    if (dx > 30) current.classList.remove("open");
  });

  document.addEventListener("pointerup", function () {
    current = null;
    moved = false;
  });

  // tap afuera cierra
  document.addEventListener("click", function (e) {
    const row = e.target.closest(".wh-swipe");
    const isTrash = e.target.closest(".wh-trash-btn");
    if (isTrash) return; // no cierres antes del click
    if (!row) closeAll(null);
  });
})();

// Chequeo cada 30 s con la pantalla visible (23/11/2026): orden nueva y servicios que le sumaron
// (avisos.js). Antes Warehouse solo consultaba al abrir y al volver a la app.
setInterval(function () {
  if (document.visibilityState !== "visible") return;
  if (typeof cargarHeaderWarehouse === "function") cargarHeaderWarehouse();
}, 30 * 1000);
