<template>
  <div class="config-page">
    <!-- ===== 页面头：主保存只有这一颗 ===== -->
    <div class="x-head">
      <h1>配置</h1>
      <span class="x-sub">API 密钥与成片参数</span>
      <span class="x-spacer"></span>
      <button class="x-btn" type="button" @click="toggleAllSecs">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M8 9.5 12 5.5l4 4" />
          <path d="M8 14.5l4 4 4-4" />
        </svg>
        <span>{{ allCollapsed ? '全部展开' : '全部收起' }}</span>
      </button>
      <button class="x-btn" type="button" @click="restartApp">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20.5 12a8.5 8.5 0 1 1-3-6.5" />
          <path d="M20.5 3.5V9H15" />
        </svg>
        <span>重启应用</span>
      </button>
      <button class="x-btn primary" type="button" @click="save" :disabled="saving">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M19.5 21h-15A1.5 1.5 0 0 1 3 19.5v-15A1.5 1.5 0 0 1 4.5 3H16l5 5v11.5A1.5 1.5 0 0 1 19.5 21z" />
          <path d="M17 21v-7.5H7V21" />
          <path d="M7.5 3v5h6.5" />
        </svg>
        <span>{{ saving ? '保存中…' : '保存配置' }}</span>
      </button>
    </div>

    <!-- 保存 / 校验反馈 -->
    <div v-if="errorMsg" class="x-tip warn">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5v5.5" />
        <path d="M12 16.5h.01" />
      </svg>
      <span>{{ errorMsg }}</span>
    </div>
    <div v-if="saveMsg" class="x-tip ok-flash">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="9" />
        <path d="m8.4 12.4 2.6 2.6 4.6-5.2" />
      </svg>
      <span>{{ saveMsg }}</span>
    </div>

    <!-- 左侧锚点导航 + 右侧卡片列（同一 grid 行，锚点才能 sticky 全程） -->
    <nav class="cfg-nav">
      <a
        v-for="s in cfgSections"
        :key="s.id"
        :class="{ on: activeSec === s.id }"
        @click="jumpTo(s.id)"
      >{{ s.label }}</a>
    </nav>

    <div class="cfg-main">

      <!-- ===== 我的业务（2026-12-13 老板要求）=====
           出稿卖什么原来写死在 src/engine/market.js（涨粉/VPN/代理计划、投放数据服务），
           换业务只能改源码，所以才被问「这软件通用吗」。
           这里三个框就是那三处的出口：填了 → 覆盖；没填 → 内置原文（跟着版本更新走）。
           禁用词表（海外不许出现国内术语）**不在界面暴露** —— 那是市场隔离的护栏。 -->
      <section class="x-card" id="sec-biz" :class="{ 'sec-collapsed': isCollapsed('biz') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('biz')" @keydown.enter.prevent="toggleSec('biz')" @keydown.space.prevent="toggleSec('biz')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3.5 8.5h17v11a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z" />
              <path d="M3.5 8.5 6 3.5h12l2.5 5" />
              <path d="M9.5 12.5v3M14.5 12.5v3" />
            </svg>
          </span>
          <h2>我的业务</h2>
          <span class="x-hint">出稿卖什么</span>
          <span class="x-spacer"></span>
          <span v-if="bizCustomized" class="x-tag ok">改成你的了</span>
          <span v-else class="x-tag">用默认</span>
        </header>
        <div class="x-card-body">
          <div class="x-field">
            <span class="x-label"><b>这套业务属于</b></span>
            <div class="stack">
              <select v-model="form.myMarket" class="x-input">
                <option v-for="o in marketOptions" :key="o.key" :value="o.key">{{ marketOptionText(o) }}</option>
              </select>
              <div class="res-line">只覆盖你选的那个市场，另一条线还是原来的讲法</div>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label"><b>我卖什么</b></span>
            <div class="stack">
              <textarea
                v-model="form.myBusiness"
                rows="5"
                class="x-input biz-textarea"
                placeholder="例：猫粮猫玩具，海外自发货"
              ></textarea>
              <div class="res-line">会原样写进生成提示词，写清卖什么、卖给谁</div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="resetBizField('business')">
                <span>恢复默认</span>
              </button>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label"><b>卖给谁</b></span>
            <div class="stack">
              <input
                v-model="form.myAudience"
                class="x-input"
                placeholder="例：想给孩子买水果的宝妈，25-40 岁"
              />
              <div class="res-line">不填 = 还用内置那句「做账号的同行 / 代运营」，卖货的客户会被当成同行</div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="resetBizField('audience')">
                <span>恢复默认</span>
              </button>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label"><b>怎么收款</b></span>
            <div class="stack">
              <input
                v-model="form.myPayment"
                class="x-input"
                placeholder="例：后台下单付 USDT"
              />
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="resetBizField('payment')">
                <span>恢复默认</span>
              </button>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label"><b>封面按钮</b></span>
            <div class="stack">
              <input
                v-model="form.myCta"
                class="x-input"
                placeholder="例：立即注册 · 你的站.com"
              />
              <div class="res-line">封面卡底部那一行，一句话</div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="resetBizField('cta')">
                <span>恢复默认</span>
              </button>
            </div>
          </div>

          <!-- —— 品牌（2026-12-13：换客户不用改代码）—— -->
          <div class="x-field">
            <span class="x-label"><b>品牌名</b></span>
            <div class="stack">
              <input v-model="form.myBrand" class="x-input" :placeholder="`不填 = ${brandDefaults.brand || '本店'}（出厂品牌名）`" />
              <div class="res-line">文案归一、封面左上角标签、封面暗纹都用它；留空 = 用上面提示里的出厂值</div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="resetBizField('brand')">
                <span>恢复默认</span>
              </button>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label"><b>品牌网址</b></span>
            <div class="stack">
              <input v-model="form.brandUrl" class="x-input" placeholder="你的站.com" />
              <div class="res-line">
                填了：文案末尾加一行、封面第 4 页、默认封面按钮的域名都换成它。留空：文案不加网址，封面按钮也不带域名
              </div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="resetBizField('brandUrl')">
                <span>恢复默认</span>
              </button>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label"><b>兜底标题</b></span>
            <div class="stack">
              <input
                v-model="form.myFallbackTitle"
                class="x-input"
                :placeholder="`不填 = ${brandDefaults.fallbackTitle || '把话说清楚，把事办明白'}（出厂标题）`"
              />
              <div class="res-line">模型没写标题、或清洗把标题删空时用它</div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="resetBizField('fallbackTitle')">
                <span>恢复默认</span>
              </button>
            </div>
          </div>

          <!-- —— 七条视频角度（2026-12-13：以前连"怎么讲"都是写死的涨粉模板）—— -->
          <details class="biz-adv">
            <summary>
              <b>视频讲什么</b>
              <span class="x-hint">7 个角度，改了就按你的讲</span>
              <span v-if="strategiesCustomized" class="x-tag ok">已改</span>
            </summary>
            <div class="biz-adv-body">
              <div v-for="r in stratRows" :key="r.key" class="biz-strat">
                <div class="biz-strat-head">
                  <b>{{ r.defaultLabel }}</b>
                  <span class="x-spacer"></span>
                  <button class="x-mini" type="button" @click="resetStratRow(r)">
                    <span>恢复默认</span>
                  </button>
                </div>
                <select v-model="r.myMarket" class="x-input biz-strat-market">
                  <option value="">市场：跟随默认（{{ r.defaultMarket }}）</option>
                  <option v-for="o in marketOptions" :key="o.key" :value="o.key">{{ strategyMarketText(o) }}</option>
                </select>
                <input v-model="r.label" class="x-input" :placeholder="'角度名：' + r.defaultLabel" />
                <input v-model="r.tag" class="x-input" :placeholder="'封面标签：' + (r.defaultTag || '（无）')" />
                <textarea v-model="r.desc" rows="3" class="x-input biz-textarea" :placeholder="r.defaultDesc"></textarea>
              </div>
            </div>
          </details>

          <!-- —— 市场管理（2026-12-22 老板：市场改成可自定义列表，不再只有海外/国内）——
               这里只有**自定义市场**：内置两个的隔离词是市场隔离的护栏，不给改
               （engine/market.js:94-108 的取舍）。隔离词留空 = 这个市场不检测串台。 -->
          <details class="biz-adv">
            <summary>
              <b>市场管理</b>
              <span class="x-hint">自建市场</span>
              <span v-if="marketRows.length" class="x-tag ok">{{ marketRows.length }} 个</span>
            </summary>
            <div class="biz-adv-body">
              <div v-for="(r, i) in marketRows" :key="r.key" class="biz-strat">
                <div class="biz-strat-head">
                  <b>{{ r.label || '未命名市场' }}</b>
                  <span class="x-spacer"></span>
                  <button class="x-mini" type="button" @click="removeMarketRow(i)">
                    <span>删除</span>
                  </button>
                </div>
                <input v-model="r.label" class="x-input" placeholder="市场名：例 宠物食品" />
                <input v-model="r.isolateText" class="x-input" placeholder="隔离词（逗号分隔）：例 千川,VPN · 留空 = 不检测串台" />
              </div>
              <button class="x-mini" type="button" @click="addMarketRow">
                <span>+ 新增市场</span>
              </button>
            </div>
          </details>
        </div>
      </section>

      <!-- ===== AI 服务 ===== -->
      <section class="x-card" id="sec-ai" :class="{ 'sec-collapsed': isCollapsed('ai') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('ai')" @keydown.enter.prevent="toggleSec('ai')" @keydown.space.prevent="toggleSec('ai')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="3.2" />
              <path d="M12 2.6v2.3M12 19.1v2.3M2.6 12h2.3M19.1 12h2.3M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4 17 7M7 17l-1.6 1.6" />
            </svg>
          </span>
          <h2>AI 服务</h2>
          <span class="x-hint">文案 / 生图 / 素材</span>
          <span class="x-spacer"></span>
        </header>
        <div class="x-card-body">


          <!-- 文案生成：供应商可选（不再写死 DeepSeek），接口地址可改 -->
          <div class="x-field">
            <span class="x-label">
              <b>文案生成</b>
              <span v-if="keyState.deepseek" class="x-tag ok">已配置</span>
              <span v-else class="x-tag warn">未配置</span>
            </span>
            <div class="stack">
              <div class="ctrl">
                <select v-model="llmProvider" class="x-select" @change="onLlmProviderChange">
                  <option v-for="p in LLM_PRESETS" :key="p.key" :value="p.key">{{ p.name }}</option>
                </select>
              </div>
              <div class="ctrl">
                <input
                  v-model="form.deepseekBaseUrl"
                  class="x-input mono"
                  :placeholder="llmPreset.baseUrl || 'https://api.example.com/v1（OpenAI 兼容）'"
                />
              </div>
              <div class="ctrl">
                <input
                  v-model="form.deepseekApiKey"
                  :type="showKeys.deepseek ? 'text' : 'password'"
                  :placeholder="llmPreset.keyHint || 'sk-...'"
                  class="x-input mono"
                  @focus="onKeyFocus('deepseek', $event)"
                  @input="markKeyEditing('deepseek')"
                />
                <button
                  class="ctrl-act"
                  type="button"
                  @click="showKeys.deepseek = !showKeys.deepseek"
                  aria-label="切换显示文案 Key"
                >
                  <svg v-if="showKeys.deepseek" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M2.6 12S6.2 5.6 12 5.6 21.4 12 21.4 12 17.8 18.4 12 18.4 2.6 12 2.6 12z" />
                    <circle cx="12" cy="12" r="2.8" />
                  </svg>
                  <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 3.5 20.5 21" />
                    <path d="M10.6 5.9A9.8 9.8 0 0 1 12 5.8c5.8 0 9.4 6.2 9.4 6.2a16 16 0 0 1-2.6 3.4" />
                    <path d="M6.5 7.3C4 9 2.6 12 2.6 12s3.6 6.2 9.4 6.2c1.2 0 2.3-.3 3.3-.7" />
                    <path d="M9.9 10a2.9 2.9 0 0 0 4.1 4.1" />
                  </svg>
                </button>
              </div>
              <div class="ctrl">
                <input
                  v-model="form.deepseekModel"
                  class="x-input mono"
                  list="llm-model-list"
                  :placeholder="llmPreset.model || 'deepseek-chat'"
                />
                <datalist id="llm-model-list">
                  <option v-for="m in modelOptions" :key="m" :value="m" />
                </datalist>
              </div>
              <div v-if="editing.deepseek" class="res-line">正在输入新 Key（不改动即保持原值）</div>
              <div v-if="validationErrors.deepseekApiKey" class="field-error">{{ validationErrors.deepseekApiKey }}</div>
              <div v-if="results.deepseek" class="res-line" :class="results.deepseek.ok ? 'ok' : 'err'">
                {{ results.deepseek.message }}
              </div>
              <div v-if="modelState.message" class="res-line" :class="modelState.ok ? 'ok' : 'err'">
                {{ modelState.message }}
              </div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="test('deepseek')" :disabled="testing.deepseek">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 3v5M15 3v5" />
                  <path d="M6 8h12v5a6 6 0 0 1-12 0z" />
                  <path d="M12 19v2" />
                </svg>
                <span>{{ testing.deepseek ? '测试中' : '测试' }}</span>
              </button>
              <button class="x-mini" type="button" @click="refreshModels" :disabled="modelState.loading">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1" />
                  <path d="M20.5 4.5V10h-5.4" />
                </svg>
                <span>{{ modelState.loading ? '查询中' : '模型列表' }}</span>
              </button>
              <details class="x-more" v-if="keyState.deepseek && !editing.deepseek">
                <summary class="x-mini">更多</summary>
                <div class="x-more-pop">
                  <button class="x-mini hi" type="button" @click="resetKey('deepseek')">更换 Key</button>
                </div>
              </details>
            </div>
          </div>

          <!-- AI 生图：供应商可选 -->
          <div class="x-field">
            <span class="x-label">
              <b>AI 生图</b>
              <span v-if="keyState.siliconflow" class="x-tag ok">已配置</span>
              <span v-else class="x-tag warn">未配置</span>
            </span>
            <div class="stack">
              <div class="ctrl">
                <select v-model="imgProvider" class="x-select" @change="onImgProviderChange">
                  <option v-for="p in IMG_PRESETS" :key="p.key" :value="p.key">{{ p.name }}</option>
                </select>
              </div>
              <div class="ctrl">
                <input
                  v-model="form.imageBaseUrl"
                  class="x-input mono"
                  :placeholder="imgPreset.baseUrl || 'https://api.example.com/v1/images'"
                />
              </div>
              <div class="ctrl">
                <input
                  v-model="form.siliconflowApiKey"
                  :type="showKeys.siliconflow ? 'text' : 'password'"
                  :placeholder="imgPreset.keyHint || 'sk-...'"
                  class="x-input mono"
                  @focus="onKeyFocus('siliconflow', $event)"
                  @input="markKeyEditing('siliconflow')"
                />
                <button
                  class="ctrl-act"
                  type="button"
                  @click="showKeys.siliconflow = !showKeys.siliconflow"
                  aria-label="切换显示生图 Key"
                >
                  <svg v-if="showKeys.siliconflow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M2.6 12S6.2 5.6 12 5.6 21.4 12 21.4 12 17.8 18.4 12 18.4 2.6 12 2.6 12z" />
                    <circle cx="12" cy="12" r="2.8" />
                  </svg>
                  <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 3.5 20.5 21" />
                    <path d="M10.6 5.9A9.8 9.8 0 0 1 12 5.8c5.8 0 9.4 6.2 9.4 6.2a16 16 0 0 1-2.6 3.4" />
                    <path d="M6.5 7.3C4 9 2.6 12 2.6 12s3.6 6.2 9.4 6.2c1.2 0 2.3-.3 3.3-.7" />
                    <path d="M9.9 10a2.9 2.9 0 0 0 4.1 4.1" />
                  </svg>
                </button>
              </div>
              <div class="ctrl">
                <input
                  v-model="form.imageModel"
                  class="x-input mono"
                  :placeholder="imgPreset.model || 'OpenMOSS-Team/MOSS-Image'"
                />
              </div>
              <div v-if="editing.siliconflow" class="res-line">正在输入新 Key（不改动即保持原值）</div>
              <div v-if="validationErrors.siliconflowApiKey" class="field-error">{{ validationErrors.siliconflowApiKey }}</div>
              <div v-if="results.siliconflow" class="res-line" :class="results.siliconflow.ok ? 'ok' : 'err'">
                {{ results.siliconflow.message }}
              </div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="test('siliconflow')" :disabled="testing.siliconflow">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 3v5M15 3v5" />
                  <path d="M6 8h12v5a6 6 0 0 1-12 0z" />
                  <path d="M12 19v2" />
                </svg>
                <span>{{ testing.siliconflow ? '测试中' : '测试' }}</span>
              </button>
              <details class="x-more" v-if="keyState.siliconflow && !editing.siliconflow">
                <summary class="x-mini">更多</summary>
                <div class="x-more-pop">
                  <button class="x-mini hi" type="button" @click="resetKey('siliconflow')">更换 Key</button>
                </div>
              </details>
            </div>
          </div>

          <!-- 真实素材搜索 -->
          <div class="x-field">
            <span class="x-label">
              <b>Pexels 素材</b>
              <span v-if="form.pexelsApiKey" class="x-tag ok">已配置</span>
              <span v-else class="x-tag warn">未配置</span>
            </span>
            <div class="stack">
              <div class="ctrl">
                <input
                  v-model="form.pexelsApiKey"
                  :type="showKeys.pexels ? 'text' : 'password'"
                  placeholder="pexels.com/api 的 Key"
                  class="x-input mono"
                />
                <button
                  class="ctrl-act"
                  type="button"
                  @click="showKeys.pexels = !showKeys.pexels"
                  aria-label="切换显示 Pexels Key"
                >
                  <svg v-if="showKeys.pexels" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M2.6 12S6.2 5.6 12 5.6 21.4 12 21.4 12 17.8 18.4 12 18.4 2.6 12 2.6 12z" />
                    <circle cx="12" cy="12" r="2.8" />
                  </svg>
                  <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 3.5 20.5 21" />
                    <path d="M10.6 5.9A9.8 9.8 0 0 1 12 5.8c5.8 0 9.4 6.2 9.4 6.2a16 16 0 0 1-2.6 3.4" />
                    <path d="M6.5 7.3C4 9 2.6 12 2.6 12s3.6 6.2 9.4 6.2c1.2 0 2.3-.3 3.3-.7" />
                    <path d="M9.9 10a2.9 2.9 0 0 0 4.1 4.1" />
                  </svg>
                </button>
              </div>
              <div v-if="validationErrors.pexelsApiKey" class="field-error">{{ validationErrors.pexelsApiKey }}</div>
              <div v-if="results.pexels" class="res-line" :class="results.pexels.ok ? 'ok' : 'err'">
                {{ results.pexels.message }}
              </div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="test('pexels')" :disabled="testing.pexels">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 3v5M15 3v5" />
                  <path d="M6 8h12v5a6 6 0 0 1-12 0z" />
                  <path d="M12 19v2" />
                </svg>
                <span>{{ testing.pexels ? '测试中' : '测试' }}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- ===== 成片效果 ===== -->
      <section class="x-card" id="sec-render" :class="{ 'sec-collapsed': isCollapsed('render') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('render')" @keydown.enter.prevent="toggleSec('render')" @keydown.space.prevent="toggleSec('render')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
              <path d="M3 9.5h18M8 4.5v5M16 4.5v5" />
              <path d="m11 12.6 3.2 2.4-3.2 2.4z" />
            </svg>
          </span>
          <h2>成片效果</h2>
          <span class="x-hint">开场镜 / 配音 / 截图素材</span>
          <span class="x-spacer"></span>
        </header>
        <div class="x-card-body">
          <div class="x-field">
            <span class="x-label"><b>开场镜</b></span>
            <div class="switch-line">
              <div
                class="x-switch"
                :class="{ on: form.heroI2V }"
                role="switch"
                :aria-checked="form.heroI2V"
                @click="form.heroI2V = !form.heroI2V"
              ><i></i></div>
              <span class="switch-text">{{ form.heroI2V ? 'AI 图生视频（Wan2.2，走硅基流动 Key）' : '全片用免费实拍素材 + 运镜' }}</span>
            </div>
          </div>

          <div class="x-field">
            <span class="x-label"><b>配音语言</b></span>
            <select v-model="form.voiceLang" class="x-select">
              <option value="auto">自动（跟字幕语言）</option>
              <option value="zh">中文（读中文文案）</option>
              <option value="en">English（读英文文案）</option>
            </select>
          </div>

          <div class="x-field">
            <span class="x-label"><b>我的截图目录</b></span>
            <input type="text" v-model="form.materialsDir" placeholder="留空则用图库素材" class="x-input mono" />
            <div class="x-actions">
              <button class="x-mini" type="button" @click="pickMaterials" :disabled="picking">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h9A1.5 1.5 0 0 1 21.5 10v8A1.5 1.5 0 0 1 20 19.5H4.5A1.5 1.5 0 0 1 3 18z" />
                </svg>
                <span>{{ picking ? '选择中' : '选择' }}</span>
              </button>
            </div>
          </div>

          <div class="x-tip warn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M10.3 4.3 2.8 17.5A1.7 1.7 0 0 0 4.3 20h15.4a1.7 1.7 0 0 0 1.5-2.5L13.7 4.3a1.9 1.9 0 0 0-3.4 0z" />
              <path d="M12 9.5v4" />
              <path d="M12 16.6h.01" />
            </svg>
            <span>
              关闭开场镜（默认）：全片用免费实拍素材 + 运镜，成本约 <b>¥0.01/条</b>。<br />
              开启开场镜：单条多花约 <b>¥1–2</b>；失败会自动回退，不影响出片。<br />
              <b>我的截图目录</b>：把 png/jpg 放进去，按文件名顺序依次作为分镜画面（图不够会循环用）。
              这是最"贴切"的方式——自己的后台、学员反馈、收款页面都能直接上视频，且不额外花钱。
            </span>
          </div>
        </div>
      </section>

      <!-- ===== 推送 ===== -->
      <section class="x-card" id="sec-push" :class="{ 'sec-collapsed': isCollapsed('push') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('push')" @keydown.enter.prevent="toggleSec('push')" @keydown.space.prevent="toggleSec('push')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 4 11.6 20.4l-2.1-6.9L2.6 11.4z" />
              <path d="m9.5 13.5 4.2-4.2" />
            </svg>
          </span>
          <h2>推送</h2>
          <span class="x-hint">出片后发到 Telegram</span>
          <span class="x-spacer"></span>
        </header>
        <div class="x-card-body">
          <div class="x-field">
            <span class="x-label">
              <b>Bot Token</b>
              <span v-if="form.tgBotToken" class="x-tag ok">已配置</span>
              <span v-else class="x-tag mute">未配置</span>
            </span>
            <div class="stack">
              <div class="ctrl">
                <input
                  v-model="form.tgBotToken"
                  :type="showKeys.tg ? 'text' : 'password'"
                  placeholder="123456:ABC-DEF..."
                  class="x-input mono"
                />
                <button
                  class="ctrl-act"
                  type="button"
                  @click="showKeys.tg = !showKeys.tg"
                  aria-label="切换显示 TG Token"
                >
                  <svg v-if="showKeys.tg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M2.6 12S6.2 5.6 12 5.6 21.4 12 21.4 12 17.8 18.4 12 18.4 2.6 12 2.6 12z" />
                    <circle cx="12" cy="12" r="2.8" />
                  </svg>
                  <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 3.5 20.5 21" />
                    <path d="M10.6 5.9A9.8 9.8 0 0 1 12 5.8c5.8 0 9.4 6.2 9.4 6.2a16 16 0 0 1-2.6 3.4" />
                    <path d="M6.5 7.3C4 9 2.6 12 2.6 12s3.6 6.2 9.4 6.2c1.2 0 2.3-.3 3.3-.7" />
                    <path d="M9.9 10a2.9 2.9 0 0 0 4.1 4.1" />
                  </svg>
                </button>
              </div>
              <div v-if="validationErrors.tgBotToken" class="field-error">{{ validationErrors.tgBotToken }}</div>
              <div v-if="results.tg" class="res-line" :class="results.tg.ok ? 'ok' : 'err'">
                {{ results.tg.message }}
              </div>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" @click="test('tg')" :disabled="testing.tg">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 3v5M15 3v5" />
                  <path d="M6 8h12v5a6 6 0 0 1-12 0z" />
                  <path d="M12 19v2" />
                </svg>
                <span>{{ testing.tg ? '测试中' : '测试' }}</span>
              </button>
            </div>
          </div>

          <div class="x-field">
            <span class="x-label"><b>频道 ID</b></span>
            <!-- 原来是直接预填 '@your_channel'：那是占位符，用户不动它点保存就落盘，
                 界面上看着「频道早就配好了」（C 组 2026-12-17）。现在空着 + 提示写法。 -->
            <input v-model="form.tgChannelId" placeholder="例：@mychannel（留空 = 不发 TG）" class="x-input mono" />
          </div>
        </div>
      </section>

      <!-- ===== 网络节点（内置 xray 内核） ===== -->
      <section class="x-card" id="sec-proxy" :class="{ 'sec-collapsed': isCollapsed('proxy') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('proxy')" @keydown.enter.prevent="toggleSec('proxy')" @keydown.space.prevent="toggleSec('proxy')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3v18" />
              <path d="M3.5 8.5h17M3.5 15.5h17" />
              <circle cx="12" cy="12" r="9" />
            </svg>
          </span>
          <h2>网络节点</h2>
          <span class="x-hint">内置代理内核，粘一条链接就行</span>
          <span class="x-spacer"></span>
          <span v-if="proxy.sk5Count" class="x-tag warn">SK5 接管中</span>
          <span v-if="proxy.running" class="x-tag ok">内核运行中</span>
          <span v-else-if="proxy.configured" class="x-tag warn">内核未启动</span>
          <span v-else class="x-tag danger">未配置</span>
        </header>
        <div class="x-card-body">
          <div v-if="proxy.sk5Count" class="x-tip warn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 4l9 16H3z" />
              <path d="M12 10v4.5" />
              <path d="M12 17.6h.01" />
            </svg>
            <span>
              现在由 <b>SK5 接管出口</b>：清单 {{ proxy.sk5Count }} 条、已分配 {{ proxy.sk5Assigned }} 个环境，一个环境走一条 SK5。
              <b>这张卡上保存的单节点不会生效</b>，也不会被拿去测出口（下面那些 IP 都是 SK5 台账的）。
              要用单节点：先去「SK5 分配」页点「清空清单与台账」，再回来保存并测试。
              <button class="x-mini" type="button" @click="gotoSk5">去 SK5 分配</button>
            </span>
          </div>

          <div class="x-field">
            <span class="x-label"><b>节点链接</b></span>
            <textarea
              v-model="proxyInput"
              class="x-input x-textarea mono"
              rows="3"
              spellcheck="false"
              placeholder="把服务商给你的链接整条粘进来：vless://xxxxxxxx@host:端口?security=reality&pbk=…#备注"
            ></textarea>
            <div class="x-actions">
              <button class="x-btn" type="button" :disabled="proxyBusy" @click="saveProxyNode">
                {{ proxyBusy ? '处理中…' : '保存并测试' }}
              </button>
            </div>
          </div>

          <div class="x-field">
            <span class="x-label">
              <b>当前状态</b>
              <span v-if="proxy.exitIp" class="x-tag ok">{{ proxy.sk5Count ? 'SK5 出口在跑' : '出口正常' }}</span>
              <span v-else-if="proxy.configured" class="x-tag warn">出口未测通</span>
              <span v-else class="x-tag mute">还没节点</span>
            </span>
            <div class="stack">
              <span class="res-line">{{ proxy.describe }}</span>
              <span v-if="proxy.exitIp" class="res-line ok">出口 IP：{{ proxy.exitIp }}<span v-if="proxy.sk5Count" class="x-hint">（SK5 台账的出口，不是这张卡上那条链接的）</span></span>
              <span v-if="proxyMsg" class="res-line" :class="proxyMsgKind">{{ proxyMsg }}</span>
            </div>
            <div class="x-actions">
              <button class="x-mini hi" type="button" :disabled="proxyBusy || !proxy.configured" @click="testProxyNode">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 3v5M15 3v5" />
                  <path d="M6 8h12v5a6 6 0 0 1-12 0z" />
                  <path d="M12 19v2" />
                </svg>
                <span>测出口</span>
              </button>
              <details class="x-more">
                <summary class="x-mini">更多</summary>
                <div class="x-more-pop">
                  <button class="x-mini" type="button" :disabled="proxyBusy || !proxy.configured" @click="restartProxyNode">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M20 12a8 8 0 1 1-2.4-5.7" />
                      <path d="M20 4.5V10h-5.5" />
                    </svg>
                    <span>重启内核</span>
                  </button>
                  <button class="x-mini danger" type="button" :disabled="proxyBusy || !proxy.configured" @click="clearProxyNode">
                    <span>清除节点</span>
                  </button>
                </div>
              </details>
            </div>
          </div>

          <div class="x-tip">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v5.5" />
              <path d="M12 7.6h.01" />
            </svg>
            <span>
              只粘一条就够了：软件自带代理内核，会自动在本机开 30 条通道（1080–1109），
              一个环境用一条，永远不会共用。当前所有账号共用这一个出口 IP。
              支持 vless / vmess / trojan / ss / socks5 / http 链接；
              节点失效时这里会显示「出口未测通」，点「更多」里的「重启内核」再测一次；
              换节点直接粘新的、再点「保存并测试」。
            </span>
          </div>
        </div>
      </section>

      <!-- ===== 浏览器 ===== -->
      <section class="x-card" id="sec-browser" :class="{ 'sec-collapsed': isCollapsed('browser') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('browser')" @keydown.enter.prevent="toggleSec('browser')" @keydown.space.prevent="toggleSec('browser')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M3 12h18" />
              <path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z" />
            </svg>
          </span>
          <h2>浏览器</h2>
          <span class="x-hint">本机服务地址</span>
          <span class="x-spacer"></span>
        </header>
        <div class="x-card-body">
          <div class="x-field">
            <span class="x-label"><b>浏览器引擎</b><span class="x-hint">账号跑在哪个浏览器软件里</span></span>
            <select v-model="form.browserType" class="x-input">
              <option value="FoxProfile">FoxProfile（本机服务）</option>
              <option value="bitbrowser">比特浏览器（BitBrowser）</option>
            </select>
            <div v-if="form.browserType === 'bitbrowser'" class="x-hint" style="margin-top:6px;line-height:1.5">
              注意：比特浏览器目前只在<b>数据采集</b>生效；登录、发帖、养号仍走 FoxProfile。
            </div>
          </div>

          <div class="x-field" v-if="form.browserType === 'bitbrowser'">
            <span class="x-label"><b>比特 API 密钥</b><span class="x-hint">比特浏览器「API」设置里那串，没设过就留空</span></span>
            <input v-model="form.bitApiKey" class="x-input mono" placeholder="没设置密钥就留空" />
          </div>

          <div class="x-field">
            <span class="x-label"><b>接口地址</b></span>
            <input v-model="form.foxApiBase" placeholder="http://127.0.0.1:8000/api/v1" class="x-input mono" />
          </div>

          <div class="x-field">
            <span class="x-label">
              <b>CDP 端口</b>
              <span class="x-tag mute">旧版直连</span>
            </span>
            <input v-model="form.cdpEndpoint" placeholder="http://localhost:9222" class="x-input mono" />
          </div>

          <div class="x-field">
            <span class="x-label">
              <b>连接状态</b>
              <span v-if="results.bit && results.bit.ok" class="x-tag ok">已连通</span>
              <span v-else-if="results.bit" class="x-tag danger">连接失败</span>
              <span v-else class="x-tag mute">未测试</span>
            </span>
            <div class="stack">
              <span v-if="foxProfiles.length" class="res-line">{{ foxProfiles.length }} 个环境可用</span>
              <span v-if="results.bit" class="res-line" :class="results.bit.ok ? 'ok' : 'err'">{{ results.bit.message }}</span>
              <span v-if="!results.bit && foxLoadError" class="res-line err">{{ foxLoadError }}</span>
            </div>
            <div class="x-actions">
              <button class="x-mini hi" type="button" @click="testBit" :disabled="testing.bit">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 3v5M15 3v5" />
                  <path d="M6 8h12v5a6 6 0 0 1-12 0z" />
                  <path d="M12 19v2" />
                </svg>
                <span>{{ testing.bit ? '测试中' : '测试连接' }}</span>
              </button>
              <details class="x-more">
                <summary class="x-mini">更多</summary>
                <div class="x-more-pop">
                  <button class="x-mini" type="button" @click="loadFoxProfiles" title="刷新环境列表">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M20 12a8 8 0 1 1-2.4-5.7" />
                      <path d="M20 4.5V10h-5.5" />
                    </svg>
                    <span>刷新环境</span>
                  </button>
                </div>
              </details>
            </div>
          </div>

          <div class="x-tip">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v5.5" />
              <path d="M12 7.6h.01" />
            </svg>
            <span>
              浏览器内核启动后会在本机开一个接口（默认 8000 端口），采集时由它自动打开对应环境。
              保存配置后点上面的「测试连接」确认能连上。CDP 端口只给旧版直连浏览器用，Camoufox 没有 CDP，一般留空即可。
            </span>
          </div>
        </div>
      </section>

      <!-- ===== 定时与启动 ===== -->
      <section class="x-card" id="sec-schedule" :class="{ 'sec-collapsed': isCollapsed('schedule') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('schedule')" @keydown.enter.prevent="toggleSec('schedule')" @keydown.space.prevent="toggleSec('schedule')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="13" r="8" />
              <path d="M12 9v4l2.5 1.5" />
              <path d="M9 2.5h6" />
            </svg>
          </span>
          <h2>定时与启动</h2>
          <span class="x-hint">应用没开 = 定时不跑</span>
          <span class="x-spacer"></span>
        </header>
        <div class="x-card-body">
          <div class="x-field">
            <span class="x-label"><b>开机自启</b></span>
            <div class="switch-line">
              <div
                class="x-switch"
                :class="{ on: form.autoStart !== false }"
                role="switch"
                :aria-checked="form.autoStart !== false"
                @click="form.autoStart = form.autoStart === false"
              ><i></i></div>
              <span class="switch-text">{{ form.autoStart !== false ? '登录后自动在托盘启动（不弹窗口）' : '不自动启动 —— 关机/重启后定时任务不会跑' }}</span>
            </div>
          </div>

          <div class="x-field">
            <span class="x-label">
              <b>补跑错过</b>
              <span class="x-tag mute">可选</span>
            </span>
            <div class="switch-line">
              <div
                class="x-switch"
                :class="{ on: form.catchUpMissed === true }"
                role="switch"
                :aria-checked="form.catchUpMissed === true"
                @click="form.catchUpMissed = form.catchUpMissed !== true"
              ><i></i></div>
              <span class="switch-text">{{ form.catchUpMissed === true ? '启动时补跑今天错过（过点 5 分钟以上、12 小时内）的任务' : '不补跑（错过的就跳过）' }}</span>
            </div>
          </div>

          <div class="x-tip">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v5.5" />
              <path d="M12 7.6h.01" />
            </svg>
            <span>
              调度器是应用的一部分：应用关掉，定时任务就不跑。开机自启让它随登录自动起来（托盘里待着，不弹窗口）；
              补跑只补「今天已过点、且当天没有任何记录」的任务，半夜的任务拖太久（超过 12 小时）不会补。
            </span>
          </div>
        </div>
      </section>

      <!-- ===== 采集账号 ===== -->
      <section class="x-card" id="sec-collect" :class="{ 'sec-collapsed': isCollapsed('collect') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('collect')" @keydown.enter.prevent="toggleSec('collect')" @keydown.space.prevent="toggleSec('collect')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="9.5" cy="8.5" r="3.5" />
              <path d="M3 20v-1.2A4.8 4.8 0 0 1 7.8 14h3.4a4.8 4.8 0 0 1 4.8 4.8V20" />
              <path d="M17 5.2a3.4 3.4 0 0 1 0 6.6" />
              <path d="M18.4 14.2A4.6 4.6 0 0 1 21 18.6V20" />
            </svg>
          </span>
          <h2>采集账号</h2>
          <span class="x-hint">每个账号绑一个浏览器内核环境</span>
          <span class="x-spacer"></span>
          <span v-if="foxProfiles.length" class="x-tag mute">{{ foxProfiles.length }} 个环境</span>
        </header>
        <div class="x-card-body">
          <div class="account-list">
            <div v-for="(acc, i) in form.accounts" :key="i" class="account-row">
              <input v-model="acc.name" placeholder="账号名称（如：主号）" class="x-input acc-name" />
              <select v-model="acc.platform" class="x-select acc-platform">
                <option value="tiktok">TikTok</option>
                <option value="xiaohongshu">小红书</option>
                <option value="facebook">Facebook</option>
                <option value="instagram">Instagram</option>
                <option value="youtube">YouTube</option>
                <option value="x">X (Twitter)</option>
              </select>
              <input
                v-model="acc.username"
                :placeholder="acc.platform === 'tiktok' ? '用户名（可留空，登录后自动填）' : '用户名（必填，如 xnow.official）'"
                class="x-input acc-user"
                :class="{ need: needUsername(acc) }"
              />
              <select v-model="acc.bitEnvId" class="x-select acc-env">
                <option value="">未指定环境</option>
                <option v-for="p in foxProfiles" :key="p.name" :value="p.name">
                  {{ p.name }}{{ p.running ? '（运行中）' : '' }}
                </option>
                <option v-if="acc.bitEnvId && !foxProfiles.some(p => p.name === acc.bitEnvId)" :value="acc.bitEnvId">
                  {{ acc.bitEnvId }}（环境不存在）
                </option>
              </select>
              <button class="x-mini del" type="button" @click="removeAccount(i)" title="删除" aria-label="删除账号">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
          </div>

          <div v-if="!form.accounts.length" class="x-empty">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="8" r="3.5" />
              <path d="M4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" />
            </svg>
            <span class="x-empty-title">还没有采集账号</span>
            <span class="x-empty-hint">点下面的「添加账号」开始</span>
          </div>

          <div class="acc-foot">
            <button class="x-btn" type="button" @click="addAccount">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 5.5v13M5.5 12h13" />
              </svg>
              <span>添加账号</span>
            </button>
          </div>

          <div class="x-tip">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v5.5" />
              <path d="M12 7.6h.01" />
            </svg>
            <span>通过浏览器内核浏览器自动打开环境采集数据（每个账号绑一个环境）。环境下拉里选的就是浏览器内核里的环境名，读不到列表时先到上面「测试连接」。</span>
          </div>
        </div>
      </section>

      <!-- ===== 数据与迁移 ===== -->
      <section class="x-card" id="sec-data" :class="{ 'sec-collapsed': isCollapsed('data') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('data')" @keydown.enter.prevent="toggleSec('data')" @keydown.space.prevent="toggleSec('data')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h9A1.5 1.5 0 0 1 21.5 10v8A1.5 1.5 0 0 1 20 19.5H4.5A1.5 1.5 0 0 1 3 18z" />
              <path d="M3 10.5h18.5" />
            </svg>
          </span>
          <h2>数据与迁移</h2>
          <span class="x-hint">视频 / 配置 / 数据库</span>
          <span class="x-spacer"></span>
        </header>
        <div class="x-card-body">
          <div class="x-field">
            <span class="x-label"><b>当前数据目录</b></span>
            <input :value="currentDataDir" disabled class="x-input mono dir-path-input" />
            <div class="x-actions">
              <button class="x-mini hi" type="button" @click="selectDir" title="选择新目录">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h9A1.5 1.5 0 0 1 21.5 10v8A1.5 1.5 0 0 1 20 19.5H4.5A1.5 1.5 0 0 1 3 18z" />
                </svg>
                <span>选择</span>
              </button>
            </div>
          </div>

          <div v-if="selectedDir" class="new-dir-box">
            <p class="new-dir-label">新目录</p>
            <p class="new-dir-path">{{ selectedDir }}</p>
            <button class="x-btn" type="button" @click="startMigrate" :disabled="migrating">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 3.5 20 8v8l-8 4.5L4 16V8z" />
                <path d="M4 8l8 4.5L20 8M12 12.5V20.5" />
              </svg>
              <span>{{ migrating ? '迁移中…' : '迁移数据到新目录' }}</span>
            </button>
            <div v-if="migrateDone" class="migrate-actions">
              <p class="migrate-hint">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m5 12.5 4.5 4.5L19 7.5" />
                </svg>
                <span>迁移完成，请重启应用生效</span>
              </p>
              <button class="x-btn" type="button" @click="restartApp">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20.5 12a8.5 8.5 0 1 1-3-6.5" />
                  <path d="M20.5 3.5V9H15" />
                </svg>
                <span>立即重启</span>
              </button>
            </div>
          </div>

          <div class="x-tip warn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M10.3 4.3 2.8 17.5A1.7 1.7 0 0 0 4.3 20h15.4a1.7 1.7 0 0 0 1.5-2.5L13.7 4.3a1.9 1.9 0 0 0-3.4 0z" />
              <path d="M12 9.5v4" />
              <path d="M12 16.6h.01" />
            </svg>
            <span>产出视频、配置、数据库等所有数据的存储目录（迁移后需重启生效）。迁移过程中不要关闭程序，完成后按提示重启。</span>
          </div>
        </div>
      </section>

      <!-- ===== 环境窗口大小 ===== -->
      <section class="x-card" id="sec-envwin" :class="{ 'sec-collapsed': isCollapsed('envwin') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('envwin')" @keydown.enter.prevent="toggleSec('envwin')" @keydown.space.prevent="toggleSec('envwin')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
              <path d="M2.5 9h19" />
              <path d="M6 6.75h.01M8.6 6.75h.01" />
            </svg>
          </span>
          <h2>环境窗口大小</h2>
          <span class="x-hint">一个值管所有环境</span>
          <span class="x-spacer"></span>
        </header>
        <div class="x-card-body">
          <div class="x-field">
            <span class="x-label"><b>窗口尺寸</b></span>
            <div class="stack">
              <input
                v-model="form.foxWindow"
                class="x-input mono fox-win"
                placeholder="1292x994"
                @keyup.enter="saveFoxWindow"
              />
              <span class="res-line dim">宽 × 高，写成 1440x900；默认 1292 × 994，改完点保存，下次打开这个环境时才生效</span>
              <span v-if="foxWindowMsg" class="res-line">{{ foxWindowMsg }}</span>
            </div>
            <div class="x-actions">
              <button class="x-btn" type="button" :disabled="foxWindowBusy" @click="saveFoxWindow">
                <span>{{ foxWindowBusy ? '保存中…' : '保存' }}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- ===== 凭据加密 ===== -->
      <section class="x-card" id="sec-secret" :class="{ 'sec-collapsed': isCollapsed('secret') }">
        <header class="x-card-head" role="button" tabindex="0" @click="toggleSec('secret')" @keydown.enter.prevent="toggleSec('secret')" @keydown.space.prevent="toggleSec('secret')">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="4" y="10.5" width="16" height="10" rx="2" />
              <path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7" />
              <path d="M12 14.5v2.5" />
            </svg>
          </span>
          <h2>凭据加密</h2>
          <span class="x-hint">明文 / 加密，换机带走</span>
          <span class="x-spacer"></span>
        </header>
        <div class="x-card-body">
          <p class="sec-desc">
            账号密码 / 2FA 密钥 / SK5 密码存在两个 JSON 文件里。开启加密后它们变成乱码，
            密钥不放在数据目录里 —— 别人只拷数据目录是打不开的。<b>换电脑请用下面的「导出凭据包」</b>，
            用一个你自己设的口令带走。
          </p>

          <div class="x-field">
            <span class="x-label"><b>加密开关</b></span>
            <div class="switch-line">
              <label class="chk">
                <input type="checkbox" :checked="secretsState.on" :disabled="secBusy" @change="onToggleSec($event)" />
                <span>{{ secretsState.on ? '已开启加密' : '现在还是明文' }}</span>
              </label>
            </div>
            <div class="x-actions">
              <button class="x-mini" type="button" :disabled="secBusy" @click="loadSecrets">刷新状态</button>
            </div>
          </div>

          <ul class="sec-files">
            <li v-for="f in secretsState.files" :key="f.rel">
              <span class="sec-rel">{{ f.rel }}</span>
              <span v-if="!f.exists" class="x-tag mute">还没生成</span>
              <span v-else-if="f.encrypted" class="x-tag ok">已加密（{{ f.bytes }} 字节）</span>
              <span v-else class="x-tag warn">明文（{{ f.bytes }} 字节）</span>
            </li>
          </ul>

          <div class="sec-row">
            <input class="x-input sec-pw" type="password" v-model="secPassword" placeholder="口令（至少 6 位，换机解开就靠它）" />
            <button class="x-btn" :disabled="secBusy || !secPassword" @click="doExport">导出凭据包</button>
            <button class="x-btn ghost" :disabled="secBusy || !secPassword" @click="doImport">从凭据包导入</button>
          </div>
          <div v-if="secMsg" class="sec-msg">{{ secMsg }}</div>
        </div>
      </section>

      <!-- 版本号：分不清装的是哪个包时看这里 -->
      <div class="version-line">当前版本 v{{ appVersionText || '—' }}</div>

    </div>
  </div>
</template>

<script setup>
import { reactive, ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app.js'

const store = useAppStore()
const form = reactive({
  // 后台模式：跑任务时把浏览器窗口停到屏幕外，不影响电脑使用（2026-11-14 用户要求）
  backgroundMode: true,
  // 开机自启（默认开：应用没开 = 定时不跑；2026-11-15 审计 P0-1）
  autoStart: true,
  // 启动时补跑今天错过的任务（默认关，用户明确打开才补）
  catchUpMissed: false,
  deepseekApiKey: '',
  // 文案模型 / 输出上限（空 / 0 = 用代码里的默认 deepseek-chat、4096）
  deepseekModel: '',
  deepseekMaxTokens: 0,
  // 文案接口地址：空 = DeepSeek 官方。换供应商（OpenAI / 月之暗面 / 通义 / 自建）填这里，
  // 后端 requirements:translate、src/engine/text.js、profile-gen 都认这个键。
  deepseekBaseUrl: '',
  siliconflowApiKey: '',
  // 生图接口地址与模型：空 = 硅基流动 + MOSS-Image
  imageBaseUrl: '',
  imageModel: '',
  pexelsApiKey: '',
  tgBotToken: '',
  // 空 = 没配（以前预填 '@your_channel'，一保存就写盘成假频道；C1 2026-12-17）
  tgChannelId: '',
  cdpEndpoint: 'http://localhost:9222',
  bitApiKey: '',
  browserType: 'FoxProfile',
  foxApiBase: 'http://127.0.0.1:8000/api/v1',
  dataDir: '',
  // 开场镜图生视频：默认关闭（唯一会额外花钱的开关，不能默认开）
  heroI2V: false,
  // 配音语言：auto = 跟字幕语言（旧行为）
  voiceLang: 'auto',
  // 用户自带截图目录
  materialsDir: '',
  accounts: [],
  // 我的业务（2026-12-13）：三样留空 = 用 src/engine/market.js 里的内置原文。
  // 框里预填的是"当前生效值"，只有用户真改过才写进 user.json ——
  // 这样以后我们更新内置文案，他的配置不会把新版盖住。
  myMarket: 'overseas',
  myBusiness: '',
  myAudience: '',
  myPayment: '',
  myCta: '',
  // 品牌（2026-12-13）：留空 = 内置 XNOW / 不显示网址 / 内置兜底标题
  myBrand: '',
  brandUrl: '',
  myFallbackTitle: '',
})

// ── AI 供应商预设（2026-12-22 老板：不要写死，用哪个大模型由用户决定）──
// 选预设只是把「常用地址 + 默认模型」填进输入框，用户还能接着改：
// 换中转站、换自建网关、填任意 OpenAI 兼容地址都行。空串 = 用后端默认值。
const LLM_PRESETS = [
  { key: 'deepseek', name: 'DeepSeek 官方', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', keyHint: 'sk-...' },
  { key: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3', keyHint: 'sk-...' },
  { key: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keyHint: 'sk-...' },
  { key: 'moonshot', name: '月之暗面', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', keyHint: 'sk-...' },
  { key: 'dashscope', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', keyHint: 'sk-...' },
  { key: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', keyHint: '' },
  { key: 'custom', name: '自定义', baseUrl: '', model: '', keyHint: 'sk-...' },
]
const IMG_PRESETS = [
  { key: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1/images', model: 'OpenMOSS-Team/MOSS-Image', keyHint: 'sk-...' },
  { key: 'custom', name: '自定义', baseUrl: '', model: '', keyHint: 'sk-...' },
]
const llmProvider = ref('deepseek')
const imgProvider = ref('siliconflow')
const llmPreset = computed(() => LLM_PRESETS.find((p) => p.key === llmProvider.value) || LLM_PRESETS[0])
const imgPreset = computed(() => IMG_PRESETS.find((p) => p.key === imgProvider.value) || IMG_PRESETS[0])
function onLlmProviderChange() {
  form.deepseekBaseUrl = llmPreset.value.baseUrl
  form.deepseekModel = llmPreset.value.model
}
function onImgProviderChange() {
  form.imageBaseUrl = imgPreset.value.baseUrl
  form.imageModel = imgPreset.value.model
}
/** 配置回填时按已存的地址反推供应商；认不出来就落到「自定义」，别把用户的地址藏起来 */
function syncProvidersFromConfig(cfg) {
  const b = String(cfg?.deepseekBaseUrl || '').trim()
  const hit = LLM_PRESETS.find((p) => p.baseUrl && p.baseUrl === b)
  llmProvider.value = hit ? hit.key : (b ? 'custom' : 'deepseek')
  const ib = String(cfg?.imageBaseUrl || '').trim()
  const ihit = IMG_PRESETS.find((p) => p.baseUrl && p.baseUrl === ib)
  imgProvider.value = ihit ? ihit.key : (ib ? 'custom' : 'siliconflow')
}

// ── 配置页折叠（2026-12-22 老板：整页太复杂，要按用户视角最优）──
// 十一块全摊开时，用户根本不知道该先填哪个。默认只展开真正常改的两块
// （「我的业务」「AI 服务」），其余收起 —— 点标题就展开。
// 不做持久化：每次进来都从「最少东西」开始，免得用户上次随手展开的九块又全摊在眼前。
const SEC_ALL = ['biz', 'ai', 'render', 'push', 'proxy', 'browser', 'schedule', 'collect', 'data', 'envwin', 'secret']
const collapsedSecs = ref(new Set(['render', 'push', 'proxy', 'browser', 'schedule', 'collect', 'data', 'envwin', 'secret']))
const isCollapsed = (k) => collapsedSecs.value.has(k)
function toggleSec(k) {
  const next = new Set(collapsedSecs.value)
  if (next.has(k)) next.delete(k)
  else next.add(k)
  collapsedSecs.value = next
}
const allCollapsed = computed(() => SEC_ALL.every((k) => collapsedSecs.value.has(k)))
function toggleAllSecs() {
  collapsedSecs.value = allCollapsed.value ? new Set() : new Set(SEC_ALL)
}
// ── 我的业务（2026-12-13）────────────────────────────────────────────
// 主进程把内置原文（engine/market.js 的 MARKETS）随 config:get 一起下发，
// 这里只用它做两件事：① 框里预填"现在生效的那段"（看着不空、不填也能跑）
// ② 保存时对照，跟内置一字不差的就存空串 —— 等于没配，以后版本更新自动跟上新文案。
const marketDefaults = ref({})
// ── 市场列表（2026-12-22）──────────────────────────────────────────────
// 主进程随 config:get 下发 [{ key, label, builtin }]（内置 2 个 + 用户自建的）。
// 渲染层不 import src/engine/market.js —— 那条链会拖进 fs-extra，必须走 IPC。
const DEFAULT_MARKET_OPTIONS = [
  { key: 'overseas', label: '海外市场', builtin: true },
  { key: 'domestic', label: '国内市场', builtin: true },
]
const marketOptions = ref([...DEFAULT_MARKET_OPTIONS])
// 内置市场的括号说明沿用原文案：业务归属那处是平台，角度归属那处是成交方式，两处措辞不一样
const MARKET_HINTS = { overseas: 'TikTok / IG / YouTube', domestic: '抖音 / 视频号' }
const STRAT_MARKET_HINTS = { overseas: 'TikTok / IG / YouTube', domestic: '微信 / 电话 / 同城' }
const MARKET_SHORT = { overseas: '海外', domestic: '国内' }
/** 下拉显示名：内置保留原来的括号说明，自定义市场只显示名字 */
function marketOptionText(o) {
  const h = MARKET_HINTS[o.key]
  return h ? `${o.label}（${h}）` : o.label
}
function strategyMarketText(o) {
  const h = STRAT_MARKET_HINTS[o.key]
  return `市场：${MARKET_SHORT[o.key] || o.label}${h ? `（${h}）` : ''}`
}
/** 界面里认得出的市场 key；认不出来（旧配置 / 被删掉的市场）回落海外 */
function knownMarketKey(key) {
  const k = String(key || '').trim().toLowerCase()
  return marketOptions.value.some((o) => o.key === k) ? k : 'overseas'
}
/** 「跟随默认（海外）」里那个短名：内置还是「海外 / 国内」，自定义用自己的 label */
function marketShortLabel(key) {
  const k = String(key || '').trim().toLowerCase()
  if (MARKET_SHORT[k]) return MARKET_SHORT[k]
  const hit = marketOptions.value.find((o) => o.key === k)
  return (hit && hit.label) || k || '海外'
}
// 「市场管理」的行：只有自定义市场能改（内置两个的隔离词是护栏，界面不给改）
const marketRows = reactive([])
// 主进程有没有把 customMarkets 下发下来。没下发（旧版主进程 / config:get 失败）时
// 保存**不许**提交 markets —— 空数组会被主进程当成"清空"，把用户建好的市场抹掉
const marketsLoaded = ref(false)
let marketKeySeq = 0   // 「+ 新增市场」的 key 去重序号（见 addMarketRow）
function buildMarketRows(cfg) {
  marketRows.splice(0, marketRows.length)
  const list = (cfg && cfg.customMarkets) || []
  for (const m of list) {
    marketRows.push({
      key: m.key,
      label: m.label || m.key,
      isolateText: (m.isolate || []).join('，'),
    })
  }
}
function addMarketRow() {
  // key 用户看不见，只用来落 markets.json 和策略归属；用时间戳生成，天然满足
  // ^[a-z][a-z0-9_-]{1,23}$（m + base36），不会撞内置两个
  // 尾缀是同一毫秒内连点两次的保险：撞 key 的话主进程的规范化会只留第一个，第二行白建
  marketRows.push({ key: `m${Date.now().toString(36)}${(marketKeySeq++).toString(36)}`, label: '', isolateText: '' })
}
function removeMarketRow(i) {
  marketRows.splice(i, 1)
}
/** 市场管理的提交内容：隔离词是逗号分隔的人话，这里拆成数组（主进程还会再 trim / 去重） */
function pickMarketsPayload() {
  return marketRows.map((r) => ({
    key: r.key,
    label: String(r.label || '').trim(),
    isolate: String(r.isolateText || '')
      .split(/[,，、;；]/)
      .map((s) => s.trim())
      .filter(Boolean),
  }))
}
// 品牌的出厂默认值（C2）：只给输入框的提示语用，保存时不写回 payload
const brandDefaults = ref({})
// 预填口径固定用海外：策略池 7 条里 6 条是海外，没配过业务的人默认走这套。
// （用户自己那套覆盖对两个市场同时生效，见 src/market-override.js 的注释。）
const bizDefault = computed(() => marketDefaults.value.overseas || {})
const bizCustomized = computed(() => {
  const d = bizDefault.value
  const changed = (v, dv) => !!String(v || '').trim() && String(v).trim() !== String(dv || '').trim()
  return changed(form.myBusiness, d.business) || changed(form.myAudience, d.audience)
    || changed(form.myPayment, d.payment) || changed(form.myCta, d.cta)
    || !!String(form.myBrand || '').trim()
    || !!String(form.brandUrl || '').trim()
    || !!String(form.myFallbackTitle || '').trim()
    || strategiesCustomized.value
})
function resetBizField(which) {
  const d = bizDefault.value
  if (which === 'market') form.myMarket = 'overseas'
  if (which === 'business') form.myBusiness = d.business || ''
  if (which === 'audience') form.myAudience = d.audience || ''
  if (which === 'payment') form.myPayment = d.payment || ''
  if (which === 'cta') form.myCta = d.cta || ''
  if (which === 'brand') form.myBrand = ''
  if (which === 'brandUrl') form.brandUrl = ''
  if (which === 'fallbackTitle') form.myFallbackTitle = ''
}
/** 只把「真改过的」写进配置；等于内置 / 空着 → 空串（= 不覆盖） */
function pickBizPayload() {
  const d = bizDefault.value
  const keep = (v, dv) => {
    const s = String(v || '').trim()
    return !s || s === String(dv || '').trim() ? '' : s
  }
  const out = {
    // 没配业务就不写 myMarket：market 只是"这套业务算哪个市场的"，
    // 空着 = 内置两套各走各的（老板现在机器上就是这个状态，行为不变）。
    // 受众也算"业务类"：只改了「卖给谁」的客户，市场必须跟着写，否则被钉成海外（复审 P6）
    myMarket: (keep(form.myBusiness, d.business) || keep(form.myAudience, d.audience)
      || keep(form.myPayment, d.payment) || keep(form.myCta, d.cta)
      // 2026-12-13：下拉本身动过也要写。原来只看四个业务框，客户只改「这套业务属于」
      // 会被写成空串，等于白改（后端 market-override.js 已能认这个键，界面不写就白修）。
      || form.myMarket !== 'overseas')
      // 原样保留认得的那个 key（内置两个 + 自定义）；认不出来才回落海外
      ? knownMarketKey(form.myMarket)
      : '',
    myBusiness: keep(form.myBusiness, d.business),
    // 受众：不填就还是内置的「同行/代运营」——那是 B 端口径，卖货客户必须能换
    myAudience: keep(form.myAudience, d.audience),
    myPayment: keep(form.myPayment, d.payment),
    myCta: keep(form.myCta, d.cta),
    // 品牌三样：空串 = 用内置。网址空 = 文案里不出现（封面第 4 页仍用内置域名，老行为不变）
    myBrand: String(form.myBrand || '').trim(),
    brandUrl: String(form.brandUrl || '').trim(),
    myFallbackTitle: String(form.myFallbackTitle || '').trim(),
  }
  // 7 条角度全量写回（见 pickStrategies 的注释）。内置原文没下发时 pickStrategies 返回 null，
  // 这时**不写这个键** —— 空对象会被主进程浅合并当成"清空"，把用户配好的角度抹掉（复审 P7）
  const strat = pickStrategies()
  if (strat) out.myStrategies = strat
  return out
}

// ── 七条视频角度（2026-12-13）────────────────────────────────────────
// 除了「卖什么」，视频**用什么角度讲**也一直是写死的（涨粉/代理/VPN/投放/0.03 元）。
// 这里把 7 条的措辞（角度名 / 封面标签 / 讲法）全开出来，客户可以换成自己的生意。
const strategyDefaults = ref({})
const stratRows = reactive([])
/** 用「内置原文 + 用户配过的值」铺 7 行 */
function buildStratRows(cfg) {
  const mine = (cfg && cfg.myStrategies) || {}
  stratRows.splice(0, stratRows.length)
  for (const [key, d] of Object.entries(strategyDefaults.value)) {
    const m = mine[key] || {}
    stratRows.push({
      key,
      market: d.market || '',
      defaultLabel: d.label || key,
      defaultTag: d.tag || '',
      defaultDesc: d.desc || '',
      defaultMarket: marketShortLabel(d.market),
      myMarket: m.market || '',
      // 2026-12-17：以前这里是空串，默认原文只挂在 placeholder 上 —— 相当于「看得见、摸不着」，
      // 想改一句话里的三个字得把整条几十字重打一遍。现在把内置原文直接填进框里，
      // 改哪句改哪句；跟出厂原文一样的段落提交时存空串（= 继续用内置），
      // 所以「已改」标记和以后出厂更新都不受影响。
      label: m.label || d.label || '',
      tag: m.tag || d.tag || '',
      desc: m.desc || d.desc || '',
    })
  }
}
function resetStratRow(row) {
  // 「恢复默认」= 填回出厂原文（跟上面「我的业务」四个框同一套手感），不是清成空框
  row.label = row.defaultLabel || ''
  row.tag = row.defaultTag || ''
  row.desc = row.defaultDesc || ''
  row.myMarket = ''
}
/**
 * 7 条全量写回。空串 = 用内置。
 * 全量写（不是"只写改过的"）是有意的：用户清空某一行时，空串会覆盖掉旧值，
 * 而 `market-override.normalizeStrategies` 会把全空的项丢掉 —— 清空 = 回到内置，一定能生效。
 */
function pickStrategies() {
  // 内置原文没下发（config:get 失败 / 主进程是旧版）→ 返回 null，调用方不写这个键。
  // 写空对象会被主进程的浅合并当成"清空"，把用户已经配好的角度抹掉（2026-12-13 复审 P7）。
  if (!Object.keys(strategyDefaults.value).length) return null
  const out = {}
  // 与出厂原文逐字相同的字段存空串：等价于「没改」，既让 normalizeStrategies 的
  // 「清空 = 回内置」语义继续成立，也不会在 user.json 里留一份看不出改没改的副本
  const keep = (v, d) => (String(v == null ? '' : v).trim() === String(d == null ? '' : d).trim() ? '' : String(v).trim())
  for (const r of stratRows) {
    out[r.key] = {
      label: keep(r.label, r.defaultLabel),
      tag: keep(r.tag, r.defaultTag),
      desc: keep(r.desc, r.defaultDesc),
      market: String(r.myMarket || '').trim(),
    }
  }
  return out
}
const strategiesCustomized = computed(() =>
  stratRows.some((r) =>
    String(r.label || '').trim() !== String(r.defaultLabel || '').trim()
    || String(r.tag || '').trim() !== String(r.defaultTag || '').trim()
    || String(r.desc || '').trim() !== String(r.defaultDesc || '').trim()
    || r.myMarket),
)

const testing = reactive({ deepseek: false, siliconflow: false, pexels: false, tg: false, bit: false })
const results = reactive({ deepseek: null, siliconflow: null, pexels: null, tg: null, bit: null })
const showKeys = reactive({ deepseek: false, siliconflow: false, pexels: false, tg: false, bitKey: false })
// 浏览器内核环境列表（给账号下拉用）
const foxProfiles = ref([])
const foxLoadError = ref('')

// ── 网络节点（内置 xray 内核，2026-10-28）──────────────────────────────
// 用户口径：「软件要给到其它用户使用，用户都是小白……用户只有一个 vless:// 节点」
// 所以这一块只有一个动作：粘链接 → 保存并测试 → 看到绿色出口 IP 就算配好了。
const proxy = reactive({ configured: false, running: false, describe: '未配置', exitIp: '', sk5Count: 0, sk5Assigned: 0 })
const proxyInput = ref('')
const proxyBusy = ref(false)
const proxyMsg = ref('')
const proxyMsgKind = ref('mute')

const router = useRouter()
function gotoSk5() {
  router.push('/sk5')
}

async function loadProxyStatus() {
  try {
    const s = await window.xnowpost.proxyStatus()
    if (!s) return
    proxy.configured = !!s.configured
    proxy.running = !!s.running
    proxy.describe = s.describe || '未配置'
    proxy.exitIp = s.exitIp || ''
    // SK5 清单非空 = 内核走多节点，这张卡的单节点不生效（engine.js 的 useMulti 同判据）
    proxy.sk5Count = Number(s?.sk5?.count) || 0
    proxy.sk5Assigned = Array.isArray(s?.sk5?.slots) ? s.sk5.slots.length : 0
    // 节点已配置但输入框还空着 → 回填（方便用户改了再存，不用去翻原链接文件）
    if (s.url && !proxyInput.value) proxyInput.value = s.url
  } catch (e) {
    proxyMsg.value = '读取节点状态失败：' + ((e && e.message) || e)
    proxyMsgKind.value = 'err'
  }
}

async function saveProxyNode() {
  const url = String(proxyInput.value || '').trim();
  if (!url) {
    proxyMsg.value = '先把节点链接粘进来（vless:// 开头那一整条）'
    proxyMsgKind.value = 'err'
    return
  }
  proxyBusy.value = true
  proxyMsg.value = '正在解析节点、重启内核…'
  proxyMsgKind.value = 'mute'
  try {
    const r = await window.xnowpost.proxyImportNode({ url })
    if (!r?.ok) {
      proxyMsg.value = '❌ ' + (r?.message || '保存失败')
      proxyMsgKind.value = 'err'
      return
    }
    proxy.configured = true
    proxy.running = true
    proxy.describe = r.describe || proxy.describe
    proxy.exitIp = r.exitIp || ''
    if (r.takeover?.active) {
      // 内核实际走 SK5，这条单节点没进配置 —— 不许报"已生效"
      proxy.sk5Count = r.takeover.count
      proxy.sk5Assigned = r.takeover.assigned
      proxyMsg.value = '⚠️ ' + (r.warning || r.takeover.message || '单节点没生效：SK5 清单正在接管出口')
      proxyMsgKind.value = 'warn'
      loadProxyStatus()
      return
    }
    proxyMsg.value = r.exitIp
      ? `✅ 已保存并生效，出口 IP：${r.exitIp}`
      : `⚠️ 已保存，但没测到出口 IP：${r.probeError || '未知原因'}（点「重启内核」再试）`
    proxyMsgKind.value = r.exitIp ? 'ok' : 'err'
  } catch (e) {
    proxyMsg.value = '❌ ' + ((e && e.message) || e)
    proxyMsgKind.value = 'err'
  } finally {
    proxyBusy.value = false
  }
}

async function testProxyNode() {
  proxyBusy.value = true
  proxyMsg.value = '正在测出口…'
  proxyMsgKind.value = 'mute'
  try {
    const r = await window.xnowpost.proxyTest()
    if (r?.ok) {
      proxy.exitIp = r.ip || ''
      proxyMsg.value = `✅ 出口通：${r.ip}`
      proxyMsgKind.value = 'ok'
    } else {
      proxyMsg.value = '❌ ' + (r?.message || '出口不通')
      proxyMsgKind.value = 'err'
    }
  } catch (e) {
    proxyMsg.value = '❌ ' + ((e && e.message) || e)
    proxyMsgKind.value = 'err'
  } finally {
    proxyBusy.value = false
  }
}

async function restartProxyNode() {
  proxyBusy.value = true
  proxyMsg.value = '正在重启内核…'
  proxyMsgKind.value = 'mute'
  try {
    const r = await window.xnowpost.proxyRestart()
    if (r?.ok) {
      proxy.exitIp = r.ip || ''
      proxyMsg.value = r.ip ? `✅ 内核已重启，出口：${r.ip}` : `⚠️ 内核已重启，但出口没通：${r.probeError || ''}`
      proxyMsgKind.value = r.ip ? 'ok' : 'err'
    } else {
      proxyMsg.value = '❌ ' + (r?.message || '重启失败')
      proxyMsgKind.value = 'err'
    }
  } catch (e) {
    proxyMsg.value = '❌ ' + ((e && e.message) || e)
    proxyMsgKind.value = 'err'
  } finally {
    proxyBusy.value = false
  }
}

async function clearProxyNode() {
  proxyBusy.value = true
  try {
    await window.xnowpost.proxyClear()
    proxy.configured = false
    proxy.running = false
    proxy.exitIp = ''
    proxy.describe = '未配置'
    proxyInput.value = ''
    proxyMsg.value = '已清除节点，内核已停止（环境里的浏览器现在打不开外网）'
    proxyMsgKind.value = 'err'
  } catch (e) {
    proxyMsg.value = '❌ ' + ((e && e.message) || e)
    proxyMsgKind.value = 'err'
  } finally {
    proxyBusy.value = false
  }
}

/**
 * 环境窗口大小（2026-12-02 老板要求：记住 + 可自定义）。
 *
 * 值就存在 `config/user.json` 的 `foxWindow`，和别的配置同一份文件，
 * 所以 onMounted 里 `Object.assign(form, rest)` 会自动把它读进来，不用单独拉。
 * 独立一个保存入口，是为了不被整表单的必填校验挡住（改个窗口大小不该要求先填 Key）。
 */
const foxWindowBusy = ref(false)
const foxWindowMsg = ref('')

const saveFoxWindow = async () => {
  const v = String((form && form.foxWindow) || '').trim().toLowerCase()
  const m = v.match(/^(\d{3,5})\s*[x*×]\s*(\d{3,5})$/)
  if (!m) {
    foxWindowMsg.value = '❌ 格式不对：要写成「宽x高」，比如 1440x900'
    return
  }
  const w = Number(m[1])
  const h = Number(m[2])
  if (w < 640 || h < 400 || w > 3840 || h > 2400) {
    foxWindowMsg.value = '❌ 尺寸超范围（宽 640~3840，高 400~2400）'
    return
  }
  foxWindowBusy.value = true
  foxWindowMsg.value = ''
  try {
    /**
     * ⚠️ 主进程的 config:save 是**整体覆盖**（saveConfig(incoming)），
     * 只传 { foxWindow } 会把数据目录、API Key 全冲成空 —— 必须先读回再合并。
     */
    const cur = await window.xnowpost.getConfig()
    const r = await window.xnowpost.saveConfig({ ...cur, foxWindow: `${w}x${h}` })
    if (r && r.ok) {
      form.foxWindow = `${w}x${h}`
      foxWindowMsg.value = `✅ 已保存 ${w}×${h} —— 关掉环境再启动，窗口就是这个大小`
    } else {
      foxWindowMsg.value = '❌ ' + ((r && r.message) || '保存失败')
    }
  } catch (e) {
    foxWindowMsg.value = '❌ ' + ((e && e.message) || e)
  } finally {
    foxWindowBusy.value = false
  }
}

// ── 文案模型（2026-10-19）────────────────────────────────────────────
// 背景：DeepSeek 把 `deepseek-chat` 静默路由到了 `deepseek-flash`，旗舰是 `deepseek-v4-pro`。
// 所以这里既让人能选模型，也把"请求的"和"服务端实际跑的"分开显示 —— 否则永远看不见被换了。
const modelOptions = ref([])
const modelState = reactive({ loading: false, ok: false, message: '', actual: '' })
// 推理型模型：会先花一大截 token 思考，max_tokens 给小了正文就是空的
const isReasoning = computed(() => /(^|[-_])(pro|reasoner|r1|thinking)(-[\w.]+)?$/i.test(String(form.deepseekModel || '').trim()))

async function refreshModels(auto = false) {
  // 自动探测（进页面时那次）在没 Key 的情况下必然失败，会把「请先填写 DeepSeek API Key 再刷新模型列表」
  // 这行红字摆在新用户第一眼的位置 —— 2026-12-24 B 机实拍到的就是这个。
  // 手动点「模型列表」时照旧报，那才是用户真想知道为什么没出来。
  if (auto && !keyState.deepseek) return
  modelState.loading = true
  modelState.ok = false
  modelState.message = ''
  try {
    const r = await window.xnowpost.aiModels()
    modelOptions.value = r.models || []
    modelState.actual = r.actual || ''
    modelState.ok = !!r.ok
    modelState.message = r.message || (r.ok ? `服务端可用 ${modelOptions.value.length} 个模型` : '查询失败')
  } catch (e) {
    modelState.message = '查询失败: ' + ((e && e.message) || e)
  } finally {
    modelState.loading = false
  }
}

// 换模型时把输出上限一起调整（推理模型必须给够，否则只出思考不出正文）
function onModelChange() {
  if (isReasoning.value) {
    if (!form.deepseekMaxTokens || form.deepseekMaxTokens < 8000) form.deepseekMaxTokens = 8000
  } else if (form.deepseekMaxTokens === 8000) {
    form.deepseekMaxTokens = 4096
  }
}

// ===== 凭据加密（2026-12-01）=====
const secretsState = reactive({ on: false, keyPath: '', files: [] })
const secBusy = ref(false)
const secPassword = ref('')
const secMsg = ref('')

async function loadSecrets() {
  const api = window.xnowpost
  if (!api || typeof api.secretsStatus !== 'function') return
  try {
    const r = await api.secretsStatus()
    if (r) {
      secretsState.on = r.on === true
      secretsState.keyPath = r.keyPath || ''
      secretsState.files = r.files || []
    }
  } catch (e) {
    secMsg.value = `读不到状态：${(e && e.message) || e}`
  }
}

async function onToggleSec(ev) {
  const want = Boolean(ev && ev.target && ev.target.checked)
  const api = window.xnowpost
  if (!api || typeof api.secretsSetEncryption !== 'function') return
  secBusy.value = true
  secMsg.value = ''
  try {
    const r = await api.secretsSetEncryption(want)
    if (r && r.ok) secMsg.value = want ? `已开启（本次加密了 ${r.migrated} 个文件）` : '已关闭：之后新写入的是明文'
    else secMsg.value = (r && r.message) || '操作失败'
    await loadSecrets()
  } catch (e) {
    secMsg.value = `失败：${(e && e.message) || e}`
  } finally {
    secBusy.value = false
  }
}

async function doExport() {
  const api = window.xnowpost
  if (!api || typeof api.secretsExport !== 'function') return
  secBusy.value = true
  secMsg.value = ''
  try {
    const r = await api.secretsExport(secPassword.value)
    if (r && r.ok) secMsg.value = `已导出到 ${r.file}（${r.count} 个文件）。这个包自己存好，忘了口令打不开`
    else if (r && r.canceled) secMsg.value = '取消了导出'
    else secMsg.value = (r && r.message) || '导出失败'
  } catch (e) {
    secMsg.value = `导出失败：${(e && e.message) || e}`
  } finally {
    secBusy.value = false
  }
}

async function doImport() {
  const api = window.xnowpost
  if (!api || typeof api.secretsImport !== 'function') return
  secBusy.value = true
  secMsg.value = ''
  try {
    const r = await api.secretsImport(secPassword.value)
    if (r && r.ok) secMsg.value = `已导入：${(r.written || []).join('、')}（重开软件后生效）`
    else if (r && r.canceled) secMsg.value = '取消了导入'
    else secMsg.value = (r && r.message) || '导入失败'
    await loadSecrets()
  } catch (e) {
    secMsg.value = `导入失败：${(e && e.message) || e}`
  } finally {
    secBusy.value = false
  }
}
setTimeout(loadSecrets, 200)   // 进页面就读一次状态（不依赖 mounted 时机）

const saving = ref(false)
const errorMsg = ref('')

// 左侧锚点导航：10 个分组，点一下跳过去；滚动时反过来高亮当前分组
const cfgSections = [
  { id: 'sec-biz', label: '我的业务' },
  { id: 'sec-ai', label: 'AI 服务' },
  { id: 'sec-render', label: '成片效果' },
  { id: 'sec-push', label: '推送' },
  { id: 'sec-proxy', label: '网络节点' },
  { id: 'sec-browser', label: '浏览器' },
  { id: 'sec-schedule', label: '定时与启动' },
  { id: 'sec-collect', label: '采集账号' },
  { id: 'sec-data', label: '数据与迁移' },
  { id: 'sec-envwin', label: '环境窗口大小' },
  { id: 'sec-secret', label: '凭据加密' },
]
const activeSec = ref('sec-ai')
function jumpTo(id) {
  const el = document.getElementById(id)
  if (!el) return
  // 锚点导航点到的段如果是收起的，先展开再滚 —— 否则点一下屏幕上什么都不变，
  // 用户会直接判定「左边这排导航是坏的」。
  const key = String(id).replace(/^sec-/, '')
  if (isCollapsed(key)) toggleSec(key)
  activeSec.value = id
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
// 滚动高亮：取「顶部已经越过 8px 的最后一个分组」，比 IntersectionObserver 稳，
// 因为这一页每个分组高度差很大（AI 服务一个卡就 230px，推送只有 70px）
function onCfgScroll() {
  const scroller = document.querySelector('.content')
  if (!scroller) return
  const top = scroller.getBoundingClientRect().top + 8
  let cur = cfgSections[0].id
  for (const s of cfgSections) {
    const el = document.getElementById(s.id)
    if (el && el.getBoundingClientRect().top <= top) cur = s.id
  }
  activeSec.value = cur
}
onMounted(() => {
  // 滚动发生在 .content 上（App.vue 的滚动容器），不是 window
  const sc = document.querySelector('.content')
  if (sc) sc.addEventListener('scroll', onCfgScroll, { passive: true })
  onCfgScroll()
})
onUnmounted(() => {
  const sc = document.querySelector('.content')
  if (sc) sc.removeEventListener('scroll', onCfgScroll)
})
const validationErrors = reactive({})
const currentDataDir = ref('')
const selectedDir = ref('')
const migrating = ref(false)
const migrateDone = ref(false)

// ===== 掩码 API Key 状态（P1-8 S4）=====
// 主进程下发的 deepseekApiKey / siliconflowApiKey 是掩码（前 6 位 + **** + 后 4 位），
// 并额外给出 hasXxxApiKey 布尔字段表示"是否已配置"。
// 前端规则：默认显示掩码；用户不改动就原样回传掩码（主进程会忽略等于掩码的值）；
// 想换 Key 必须显式点「重新设置密钥」清空输入框。
const keyState = reactive({ deepseek: false, siliconflow: false })
const editing = reactive({ deepseek: false, siliconflow: false })
const maskSnapshot = reactive({ deepseek: '', siliconflow: '' })

const KEY_FIELDS = { deepseek: 'deepseekApiKey', siliconflow: 'siliconflowApiKey' }

// 是否是掩码值（含 * 或是刚下发的掩码快照）——判重/校验时要跳过
function isMaskValue(name, v) {
  return !!v && (String(v).includes('*') || v === maskSnapshot[name])
}

function applyKeyState(config) {
  const c = config || {}
  // 兼容尚未实现 hasXxxApiKey 的主进程版本：掩码非空同样视为"已配置"
  keyState.deepseek = typeof c.hasDeepseekApiKey === 'boolean' ? c.hasDeepseekApiKey : !!c.deepseekApiKey
  keyState.siliconflow = typeof c.hasSiliconflowApiKey === 'boolean' ? c.hasSiliconflowApiKey : !!c.siliconflowApiKey
  maskSnapshot.deepseek = c.deepseekApiKey || ''
  maskSnapshot.siliconflow = c.siliconflowApiKey || ''
  editing.deepseek = false
  editing.siliconflow = false
}

// 聚焦时若仍是掩码则全选，用户直接输入即可整体替换，避免把新字符拼进掩码
function onKeyFocus(name, e) {
  if (editing[name] || !e || !e.target) return
  if (isMaskValue(name, e.target.value)) e.target.select()
}

function markKeyEditing(name) {
  editing[name] = true
}

// 「重新设置密钥」：清空输入框让用户输入新值（掩码不能被当成真实值提交）
function resetKey(name) {
  form[KEY_FIELDS[name]] = ''
  editing[name] = true
  showKeys[name] = true
}

const FIELD_LABELS = {
  deepseekApiKey: 'DeepSeek API Key',
  siliconflowApiKey: '硅基流动 API Key',
  pexelsApiKey: 'Pexels API Key',
  tgBotToken: 'Telegram Bot Token',
  tgChannelId: 'Telegram 频道 ID',
  cdpEndpoint: 'CDP 端口',
}

function validate() {
  for (const k of Object.keys(validationErrors)) delete validationErrors[k]
  // 掩码值不参与格式校验（它本来就不是真实 Key）
  if (form.deepseekApiKey && !isMaskValue('deepseek', form.deepseekApiKey) && !form.deepseekApiKey.startsWith('sk-')) {
    validationErrors.deepseekApiKey = 'DeepSeek Key 通常以 sk- 开头'
  }
  if (form.siliconflowApiKey && !isMaskValue('siliconflow', form.siliconflowApiKey) && form.siliconflowApiKey.length < 8) {
    validationErrors.siliconflowApiKey = 'API Key 长度不足，请检查'
  }
  // 掩码值（123456******abcd）不是真 Token，必须跳过格式校验，
  // 否则「已配置」的号每次保存都被这条拦住 → token 永远存不进去（2026-11-29 修）
  if (form.tgBotToken && !isMaskValue('tgBotToken', form.tgBotToken) && !/^\d+:[\w-]+$/.test(form.tgBotToken)) {
    validationErrors.tgBotToken = 'Token 格式应为 123456:ABC-DEF...'
  }
  if (form.pexelsApiKey && form.pexelsApiKey.length < 10) {
    validationErrors.pexelsApiKey = 'Key 长度不足，请检查'
  }
  return Object.keys(validationErrors).length === 0
}

onMounted(async () => {
  // 首个 await 抛错不能阻断后面的初始化（P2-3）
  try {
    const config = await window.xnowpost.getConfig()
    // has* 开头的键（hasDeepseekApiKey / hasPexelsApiKey / hasTgBotToken …）、appVersion、
    // marketDefaults 都是主进程下发的派生字段，只用于 UI 判断。
    // ⚠️ 必须按前缀滤掉：以前只点名排除了 hasDeepseekApiKey / hasSiliconflowApiKey，
    // 于是 Object.assign 把 hasPexelsApiKey 这类也塞进 form，点一次保存就写进 user.json
    // 变成垃圾键（2026-12-13 实机验收时从"新增键"清单里抓到）。
    const cfgRaw = config || {}
    const md = cfgRaw.marketDefaults
    const rest = Object.fromEntries(
      Object.entries(cfgRaw).filter(([k]) => !/^has[A-Z]/.test(k) && k !== 'appVersion'
        && k !== 'marketDefaults' && k !== 'strategyDefaults' && k !== 'myStrategies'
        && k !== 'brandDefaults' && k !== 'markets' && k !== 'customMarkets'),
    )
    Object.assign(form, rest)
    marketDefaults.value = md || {}
    // 市场列表先落位，再铺角度行（角度行里的「跟随默认（海外）」要查这张表）
    if (Array.isArray(cfgRaw.markets) && cfgRaw.markets.length) marketOptions.value = cfgRaw.markets
    marketsLoaded.value = Array.isArray(cfgRaw.customMarkets)
    buildMarketRows(cfgRaw)
    brandDefaults.value = cfgRaw.brandDefaults || {}
    strategyDefaults.value = cfgRaw.strategyDefaults || {}
    buildStratRows(cfgRaw)
    // 「我的业务」：配置里没配过就预填内置原文 —— 框看着是满的，改一个字才开始算"你的"
    const bizD = bizDefault.value
    if (!form.myBusiness) form.myBusiness = bizD.business || ''
    if (!form.myAudience) form.myAudience = bizD.audience || ''
    if (!form.myPayment) form.myPayment = bizD.payment || ''
    if (!form.myCta) form.myCta = bizD.cta || ''
    // 没配过市场 → 落在列表第一个（内置排序第一个是海外，老机器行为不变）
    if (!form.myMarket) form.myMarket = (marketOptions.value[0] && marketOptions.value[0].key) || 'overseas'
    // 窗口大小从没配过 → 输入框里显示默认值（就是环境实际在用的 1292x994）
    if (!form.foxWindow) form.foxWindow = '1292x994'
    if (cfgRaw.appVersion) appVersionText.value = cfgRaw.appVersion
    applyKeyState(config)
    // 还没填 DeepSeek Key（新装机第一次点「配置」）：视口直接落到「AI 服务」段。
    // 首页不再放引导卡（2026-12-24 老板），这一页就是引导本身 —— 第一眼必须是 Key 输入框，
    // 别让人先看到「我的业务」那几栏。已配好的用户保持默认位置，不打扰。
    if (!(cfgRaw && cfgRaw.hasDeepseekApiKey)) {
      requestAnimationFrame(() => { try { jumpTo('sec-ai') } catch (_) {} })
    }
    // 已存的接口地址反推出供应商，打开页面就是用户上次选的那个（不是永远显示 DeepSeek）
    syncProvidersFromConfig(config)
    } catch (e) {
      errorMsg.value = '读取配置失败: ' + ((e && e.message) || e)
    }
  try {
    const dirResult = await window.xnowpost.getDataDir()
    currentDataDir.value = dirResult.path
  } catch (_) {}
  // 拉一次浏览器内核环境列表填充下拉（连不上就提示，不阻断页面）
  loadFoxProfiles()
  // 网络节点状态（内核在不在跑、出口 IP）
  loadProxyStatus()
  // 顺手探测一次「实际在跑哪个模型」（只花 1 个 token；慢也不阻塞页面）
  refreshModels(true)
})

// 读取浏览器内核环境列表（下拉选项）
async function loadFoxProfiles() {
  foxLoadError.value = ''
  try {
    const r = await window.xnowpost.listFoxProfiles()
    if (r && r.ok) {
      foxProfiles.value = r.list || []
    } else {
      foxProfiles.value = []
      foxLoadError.value = `读取环境列表失败：${(r && r.message) || '未知错误'}（请确认浏览器内核已启动）`
    }
  } catch (e) {
    foxProfiles.value = []
    foxLoadError.value = '读取环境列表失败: ' + ((e && e.message) || e)
  }
}

const saveMsg = ref('')
const appVersionText = ref('')
const picking = ref(false)

// 选「我的截图目录」：复用主进程的目录选择器，只换个标题
async function pickMaterials() {
  picking.value = true
  try {
    const r = await window.xnowpost.selectDataDir({ title: '选择存放截图的文件夹' })
    if (r && r.ok && r.path) form.materialsDir = r.path
  } catch (e) {
    errorMsg.value = '选择目录失败: ' + ((e && e.message) || e)
  } finally {
    picking.value = false
  }
}

function addAccount() {
  form.accounts.push({ name: '', platform: 'tiktok', bitEnvId: '', username: '' })
}

/**
 * 这个平台的账号是不是"必须填用户名"。
 * Instagram / 小红书 / X 的采集器要靠 handle 打开账号主页；
 * TikTok 有登录后自动写回的兜底，留空也能跑。
 */
function needUsername(acc) {
  if (!acc) return false
  const p = String(acc.platform || 'tiktok')
  return p !== 'tiktok' && !String(acc.username || '').trim()
}

function removeAccount(i) {
  form.accounts.splice(i, 1)
}

async function save() {
  if (!validate()) {
    errorMsg.value = '请修正标红的字段后再保存'
    return
  }
  saving.value = true
  errorMsg.value = ''
  saveMsg.value = ''
  try {
    const payload = JSON.parse(JSON.stringify(form))
    // 「我的业务」：只写真改过的，等于内置的存空 —— 主进程 saveConfig 是合并写，
    // 空串不会删掉别的键，也不会把内置文案锁死在一个旧版本上。
    Object.assign(payload, pickBizPayload())
    // 自定义市场（2026-12-22）：主进程没下发过 customMarkets 就**不提交这个键** ——
    // 提交空数组等于把用户建好的市场列表清空（跟上面 myStrategies 同一个坑）
    if (marketsLoaded.value) payload.markets = pickMarketsPayload()
    // 用户点了「重新设置密钥」却没填新值 → 回传原掩码，避免把已保存的 Key 误清空
    if (editing.deepseek && !payload.deepseekApiKey) payload.deepseekApiKey = maskSnapshot.deepseek
    if (editing.siliconflow && !payload.siliconflowApiKey) payload.siliconflowApiKey = maskSnapshot.siliconflow
    // 频道 ID 的出厂占位符不许落盘：非空字符串会被当成「已配」，还会把 .env 里的真值盖成假值（C1）
    if (String(payload.tgChannelId || '').trim() === '@your_channel') payload.tgChannelId = ''
    // 其余情况原样回传掩码即可（主进程会把"等于掩码的值"视为用户没改）
    await store.saveConfig(payload)
    // 保存成功后重新拉取配置：把刚输入的明文 Key 换回掩码，并刷新"已配置"状态
    // 2026-12-22：改走 store.loadConfig()，让 store.config 也带着 config:get 下发的
    // markets / customMarkets —— 否则首页（Dashboard）的分组读的是刚提交的那份只剩自定义项的
    // markets，内置两组的策略会凭空少一半，直到重启才恢复。
    try {
      await store.loadConfig()
      const latest = store.config || {}
      if (Array.isArray(latest.markets) && latest.markets.length) marketOptions.value = latest.markets
      buildMarketRows(latest)
      form.deepseekApiKey = latest.deepseekApiKey || ''
      form.siliconflowApiKey = latest.siliconflowApiKey || ''
      applyKeyState(latest)
      syncProvidersFromConfig(latest)
    } catch (_) {}
    saveMsg.value = '✅ 配置已保存'
    setTimeout(() => (saveMsg.value = ''), 3000)
  } catch (e) {
    errorMsg.value = '保存失败: ' + (e.message || e)
    setTimeout(() => (errorMsg.value = ''), 5000)
  }
  saving.value = false
}

async function test(type) {
  testing[type] = true
  results[type] = null
  errorMsg.value = ''
  try {
    if (type === 'deepseek' || type === 'siliconflow') {
      // 这两个 Key 前端只有掩码，不能拿去测试：
      // 主进程会自己读取已保存的真实密钥做连通性测试（S4 掩码契约）。
      // 注意：未保存的新 Key 不会被测试到，需先保存再点测试。
      results[type] = await window.xnowpost.testApi(type)
    } else {
      // Pexels / TG Token 未做掩码，仍按原逻辑传值（主进程优先用传入值，否则回退已保存配置）
      const keyMap = { pexels: 'pexelsApiKey', tg: 'tgBotToken' }
      results[type] = await window.xnowpost.testApi(type, form[keyMap[type]] || '')
    }
  } catch (e) {
    results[type] = { ok: false, message: 'IPC 调用失败: ' + (e.message || e) }
  }
  testing[type] = false
}

async function testBit() {
  testing.bit = true
  results.bit = null
  try {
    results.bit = await window.xnowpost.testBit(form.bitApiKey || undefined)
  } catch (e) {
    results.bit = { ok: false, message: '调用失败: ' + (e.message || e) }
  }
  testing.bit = false
  // 顺便刷新环境下拉，省得用户再点一次刷新
  if (results.bit && results.bit.ok) loadFoxProfiles()
}

// === 数据目录 ===
async function selectDir() {
  errorMsg.value = ''
  const result = await window.xnowpost.selectDataDir()
  if (result.ok && result.path) {
    selectedDir.value = result.path
    migrateDone.value = false
  }
}

async function startMigrate() {
  if (!selectedDir.value) return
  migrating.value = true
  errorMsg.value = ''
  migrateDone.value = false
  try {
    const result = await window.xnowpost.migrateData(selectedDir.value)
    if (result.ok) {
      migrateDone.value = true
      currentDataDir.value = selectedDir.value  // 显示迁移后的目录（重启后生效）
    } else {
      errorMsg.value = result.message || '迁移失败'
    }
  } catch (e) {
    errorMsg.value = '迁移失败: ' + (e.message || e)
  }
  migrating.value = false
}

function restartApp() {
  window.xnowpost.restartApp()
}
</script>

<style scoped>
/* 折叠（2026-12-22）：标题即把手，箭头用 CSS 生成，DOM 里不多塞节点 */
.x-card-head {
  cursor: pointer;
  user-select: none;
}
.x-card-head::after {
  content: '▾';
  margin-left: 8px;
  font-size: 11px;
  line-height: 1;
  opacity: 0.4;
}
.x-card-head:hover::after {
  opacity: 0.75;
}
.x-card.sec-collapsed .x-card-head::after {
  content: '▸';
}
.x-card.sec-collapsed .x-card-body {
  display: none;
}
.x-card-head:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 3px;
  border-radius: 6px;
}
/* ── 页面骨架：左侧锚点 + 右侧卡片列（同一 grid 行，锚点全程 sticky） ── */
.config-page {
  display: grid;
  grid-template-columns: 148px minmax(0, 1fr);
  column-gap: 18px;
  row-gap: 14px;
  align-items: start;
}
.config-page > .x-head,
.config-page > .x-tip {
  grid-column: 1 / -1;
}
.cfg-nav {
  grid-column: 1;
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
}
.cfg-nav a {
  padding: 6px 8px;
  border-radius: var(--r-sm);
  font-size: var(--fs-callout);
  line-height: var(--lh-callout);
  color: var(--text-2);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
.cfg-nav a:hover {
  background: var(--surface-3);
  color: var(--text);
}
.cfg-nav a.on {
  background: var(--brand-soft);
  color: var(--text);
  font-weight: 600;
}
.cfg-main {
  grid-column: 2;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
@media (max-width: 900px) {
  .config-page {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .cfg-nav {
    position: static;
    flex-direction: row;
    flex-wrap: wrap;
  }
}

/* ── 字段行：标签列宽固定，控件列吃满，操作列靠右 ── */
.x-field {
  grid-template-columns: 164px minmax(0, 1fr) 148px;
  gap: 12px;
}
.x-field .x-label {
  flex-wrap: wrap;
  row-gap: 2px;
}
.x-field .x-label b {
  white-space: nowrap;
}
.x-actions {
  align-items: center;
}
@media (max-width: 1180px) {
  .x-field {
    grid-template-columns: 148px minmax(0, 1fr) 148px;
    gap: 10px;
  }
}
@media (max-width: 920px) {
  .x-field {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
  .x-field .x-actions {
    justify-content: flex-start;
  }
}

/* 控件 + 行内动作（显示/隐藏 Key 之类的图标按钮） */
.ctrl {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ctrl > .x-input,
.ctrl > .x-select {
  flex: 1 1 auto;
  min-width: 0;
}
.ctrl-act {
  flex: 0 0 auto;
  width: var(--ctl-h);
  height: var(--ctl-h);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-sm);
  border: 1px solid var(--border-strong);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease),
              border-color var(--dur-1) var(--ease);
}
.ctrl-act:hover {
  background: var(--ctl-bg-hover);
  color: var(--text);
  border-color: var(--border-strong);
}
.ctrl-act svg {
  width: 15px;
  height: 15px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.8;
}

/* 七条视频角度（折叠区）：一条一行，展开后竖向排 */
.biz-adv {
  margin-top: 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
}
.biz-adv > summary {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  list-style: none;
  font-size: var(--fs-footnote);
}
.biz-adv > summary::-webkit-details-marker { display: none; }
.biz-adv-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 12px;
}
.biz-strat {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-bottom: 12px;
  border-bottom: 1px dashed var(--border);
}
.biz-strat:last-child {
  border-bottom: none;
  padding-bottom: 0;
}
.biz-strat-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-footnote);
}
/* 角度名和「海外/国内」不许被压缩（否则两段字会叠在一起） */
.biz-strat-head > b,
.biz-strat-head > .x-hint {
  flex: 0 0 auto;
  white-space: nowrap;
}
.biz-strat-head > .x-hint { color: var(--text-3); }
.biz-strat-head > .x-spacer { flex: 1 1 auto; }

/* 行内「更多」：低频动作收进原生 details，不占视觉重量 */
.x-more {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
}
.x-more > summary {
  list-style: none;
}
.x-more > summary::-webkit-details-marker {
  display: none;
}
.x-more[open] > summary {
  background: var(--ctl-bg-hover);
  color: var(--text);
  border-color: var(--border-strong);
}
/* 就地展开，不走 absolute 浮层。
   原因：本页在 .x-card{overflow:hidden} 里，绝对定位的浮层一旦落在卡片最后一行，
   「更换 Key / 重启内核 / 清除节点 / 刷新环境」会被整块裁掉、用户点不到。
   代价只是展开时该字段行变高，比按钮消失好。 */
.x-more-pop {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
  padding: 6px;
  min-width: 116px;
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-sm);
  box-shadow: var(--shadow-2);
}

/* 字段里的「控件 + 结果/错误提示」竖排 */
.stack {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

/* 测试结果 / 状态文字 */
.res-line {
  font-size: var(--fs-footnote);
  line-height: 1.6;
  color: var(--text-3);
  word-break: break-word;
}
.res-line.ok { color: var(--ok); }
.res-line.err { color: var(--danger); }
.res-line.warn { color: var(--warn); }
.res-line.dim { color: var(--text-3); }

/* 我的业务：x-input 是固定高度的单行样式，textarea 要自己撑开（否则只剩一行看不见内容） */
.biz-textarea {
  height: auto;
  min-height: 118px;
  padding: 8px 10px;
  line-height: 1.65;
  resize: vertical;
  font-family: inherit;
  max-height: 260px;
}

.field-error {
  font-size: var(--fs-footnote);
  line-height: 1.6;
  color: var(--danger);
}

/* 开关行 */
.switch-line {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.switch-text {
  font-size: var(--fs-callout);
  color: var(--text-2);
}

/* 保存成功提示条 */
.x-tip.ok-flash {
  background: var(--ok-soft);
  border-color: var(--ok-line);
  color: var(--text);
}
.x-tip.ok-flash svg { stroke: var(--ok); }
.x-tip b { color: var(--text); font-weight: 600; }

/* ── 采集账号 ── */
.account-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 6px;
}
.account-row {
  display: grid;
  grid-template-columns: minmax(96px, 1.4fr) 118px minmax(110px, 1.6fr) minmax(110px, 1.5fr) 30px;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
}
.acc-name,
.acc-platform,
.acc-user,
.acc-env {
  min-width: 0;
}
/* 该填没填：只加一圈警告色描边，不报红（红只表示失败） */
.acc-user.need { border-color: var(--warn-line); }
.acc-foot { padding: 12px 0 2px; }
.x-mini.del { color: var(--text-3); }
.x-mini.del:hover {
  color: var(--danger);
  background: var(--danger-soft);
  border-color: var(--danger-line);
}

/* ── 数据目录与迁移 ── */
.dir-path-input { color: var(--text-2); }
.dir-path-input:disabled {
  opacity: 1;
  background: var(--surface-2);
  cursor: default;
}
.new-dir-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  margin: 10px 0 4px;
  padding: 12px 14px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
}
.new-dir-label {
  margin: 0;
  font-size: var(--fs-subhead);
  color: var(--text-3);
}
.new-dir-path {
  margin: 0;
  font-size: var(--fs-callout);
  color: var(--text);
  font-family: var(--font-mono);
  word-break: break-all;
}
.migrate-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.migrate-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: var(--fs-callout);
  color: var(--ok);
}
.migrate-hint svg {
  width: 14px;
  height: 14px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.9;
}

/* ── 环境窗口大小 ── */
.fox-win { max-width: 180px; }

/* ── 凭据加密 ── */
.sec-desc {
  margin: 0 0 6px;
  font-size: var(--fs-callout);
  line-height: 1.75;
  color: var(--text-2);
}
.chk {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-body);
  color: var(--text-2);
  cursor: pointer;
}
.chk input {
  width: 15px;
  height: 15px;
  accent-color: var(--brand-fill);
  cursor: pointer;
}
.sec-files {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sec-files li {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--fs-callout);
}
.sec-rel {
  font-family: var(--font-mono);
  font-size: var(--fs-footnote);
  color: var(--text-3);
}
.sec-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 14px;
}
.sec-pw { max-width: 320px; }
.sec-msg {
  margin-top: 10px;
  font-size: var(--fs-callout);
  color: var(--brand);
  word-break: break-all;
}

/* 版本号 */
.version-line {
  font-size: var(--fs-footnote);
  color: var(--text-3);
  text-align: right;
  letter-spacing: var(--tr-footnote);
}

</style>
