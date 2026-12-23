// 启动守卫：装机版白屏时把真实错误画到页面上（CSP 禁止 inline script，所以做成外链文件）
// 只在出现未捕获错误时显示，正常情况零影响。
;(function () {
  function show(msg, detail) {
    try {
      var d = document.createElement('pre')
      d.style.cssText =
        'position:fixed;inset:0;margin:0;padding:18px;background:#fff;color:#c00;' +
        'font:12px/1.5 Consolas,monospace;white-space:pre-wrap;z-index:2147483647;overflow:auto'
      d.textContent = 'BOOT ERROR\n' + msg + '\n\n' + (detail || '')
      document.body.appendChild(d)
    } catch (e) {}
  }
  window.addEventListener('error', function (e) {
    var err = e.error || {}
    show(e.message || String(e), (e.filename || '') + ':' + (e.lineno || 0) + '\n' + (err.stack || ''))
  })
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason || {}
    show('unhandledrejection: ' + (r.message || String(r)), r.stack || '')
  })
  // 8 秒后 #app 还是空的，就说明挂载没跑起来（不是报错，是被拦或卡住）
  setTimeout(function () {
    var app = document.getElementById('app')
    if (app && app.innerHTML.trim().length === 0) {
      show('MOUNT EMPTY: 8 秒后 #app 仍为空', 'url=' + location.href + '\nhasBridge=' + typeof window.xnowpost)
    }
  }, 8000)
})()
