// 启动守卫：装机版白屏时把真实错误画到页面上（CSP 禁止 inline script，所以做成外链文件）
// 只在真出错时显示；挂载慢（虚拟机/RDP/CPU 被抢，实测 43 秒才挂上）不再误报，
// 一旦 #app 挂上就把遮盖撤掉 —— 2026-12-26 B 机事故：8 秒硬判 + 覆盖层不撤，真界面被红字盖死。
;(function () {
  var box = null // 真错误的全屏遮盖
  var mountBox = null // 挂载看门狗的遮盖（挂上就撤）

  function makeBox() {
    var d = document.createElement('pre')
    d.style.cssText =
      'position:fixed;inset:0;margin:0;padding:18px;background:#fff;color:#c00;' +
      'font:12px/1.5 Consolas,monospace;white-space:pre-wrap;z-index:2147483647;overflow:auto'
    return d
  }

  function show(msg, detail) {
    try {
      var text = 'BOOT ERROR\n' + msg + '\n\n' + (detail || '')
      if (box) {
        box.textContent = text
        return
      }
      box = makeBox()
      box.textContent = text
      document.body.appendChild(box)
    } catch (e) {}
  }

  function showMount(msg, detail) {
    try {
      if (mountBox) return
      mountBox = makeBox()
      mountBox.textContent = 'BOOT ERROR\n' + msg + '\n\n' + (detail || '')
      document.body.appendChild(mountBox)
    } catch (e) {}
  }

  function dropMount() {
    try {
      if (mountBox && mountBox.parentNode) mountBox.parentNode.removeChild(mountBox)
    } catch (e) {}
    mountBox = null
  }

  function isMounted() {
    try {
      var app = document.getElementById('app')
      return !!(app && app.innerHTML.trim().length > 0)
    } catch (e) {
      return false
    }
  }

  // 界面已经能用时，一个运行时错误不该把整个 app 盖死 —— 只记日志（主进程会转发 renderer console）
  window.addEventListener('error', function (e) {
    var err = e.error || {}
    var detail = (e.filename || '') + ':' + (e.lineno || 0) + '\n' + (err.stack || '')
    if (isMounted()) {
      try {
        console.error('[boot-guard] uncaught error（界面已挂载，不遮盖）: ' + (e.message || e) + '\n' + detail)
      } catch (x) {}
      return
    }
    show(e.message || String(e), detail)
  })

  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason || {}
    var detail = r.stack || ''
    if (isMounted()) {
      try {
        console.error('[boot-guard] unhandledrejection（界面已挂载，不遮盖）: ' + (r.message || String(r)) + '\n' + detail)
      } catch (x) {}
      return
    }
    show('unhandledrejection: ' + (r.message || String(r)), detail)
  })

  // 挂载看门狗：8 秒开始盯，每 1.5 秒一次，最长看 5 分钟。
  //   · 挂上了 → 撤掉遮盖（慢挂载不误报；先报过也能自愈）
  //   · 90 秒还空 → 出一次提示（真白屏，值得看日志）
  var START_MS = 8000
  var GIVE_UP_MS = 90000
  var STOP_MS = 300000
  var TICK_MS = 1500
  var t0 = Date.now()

  function watch() {
    if (isMounted()) {
      dropMount()
      return
    }
    var elapsed = Date.now() - t0
    if (elapsed >= GIVE_UP_MS && !mountBox) {
      showMount(
        'MOUNT EMPTY: ' + Math.round(elapsed / 1000) + ' 秒后 #app 仍为空',
        'url=' + location.href + '\nhasBridge=' + typeof window.xnowpost
      )
    }
    if (elapsed < STOP_MS) setTimeout(watch, TICK_MS)
  }

  setTimeout(watch, START_MS)
})()
