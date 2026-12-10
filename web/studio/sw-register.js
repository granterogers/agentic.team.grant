/*
  Keep this build's static files on the device, and never run the previous build after a release (#521).

  sw.js keeps each build's static files in a cache named after that build, so a returning visit does not download them again.
  The catch, found on 10 December 2026 when the Add to Slack button "was not deployed": on the first visit after a release,
  the PREVIOUS build's worker still controls the page, so app.js and every other module come from the previous build's cache,
  and only the next load is current. The page then shows last release's screens while config.js (never cached) names the new
  one.

  So: register this build's worker, and if the page is controlled by a worker of a different build, wait for this build's
  worker to take over and reload once. The reload is guarded per build in sessionStorage, so a worker that never takes over
  cannot cause a loop, and it is given up after 15 seconds. Classic script, loaded after config.js and before the modules.
  sw.js never caches this file, so a release always runs this release's copy.
*/
;(function () {
  var sw = navigator.serviceWorker
  var build = window.HQ_VERSION
  if (!sw || !build) return

  sw.register('/sw.js?v=' + encodeURIComponent(build)).catch(function () {
    /* The page works without it. */
  })

  var running = ''
  try {
    running = sw.controller ? new URL(sw.controller.scriptURL).searchParams.get('v') || '' : ''
  } catch (e) {
    running = ''
  }
  // No controller: nothing was served from a cache. The same build: everything is current.
  if (running === '' || running === build) return

  var KEY = 'hq.sw.reloaded'
  try {
    if (sessionStorage.getItem(KEY) === build) return
  } catch (e) {
    return
  }

  var done = false
  var reload = function () {
    if (done) return
    done = true
    try {
      sessionStorage.setItem(KEY, build)
    } catch (e) {
      return
    }
    location.reload()
  }
  sw.addEventListener('controllerchange', reload)
  // Already taken over by the time this ran.
  sw.ready
    .then(function (reg) {
      var url = reg.active ? reg.active.scriptURL : ''
      var now = sw.controller ? sw.controller.scriptURL : ''
      if (url.indexOf('v=' + encodeURIComponent(build)) !== -1 && now === url) reload()
    })
    .catch(function () {})
  setTimeout(function () {
    done = true
  }, 15000)
})()
