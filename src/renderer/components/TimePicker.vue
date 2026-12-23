<template>
  <div class="tp-wrap">
    <!-- 触发按钮 -->
    <button class="tp-trigger" @click="show = true" type="button">
      {{ modelValue }}
      <svg
        class="tp-chevron"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>

    <!-- 弹窗 -->
    <Teleport to="body">
      <Transition name="tp-fade">
        <div v-if="show" class="tp-mask" @click.self="cancel">
          <Transition name="tp-pop" appear>
            <div class="tp-modal x-pop">
              <!-- 头部 -->
              <div class="tp-hd">
                <button class="tp-btn" @click="cancel" type="button">取消</button>
                <span class="tp-title">选择时间</span>
                <button class="tp-btn tp-done" @click="confirm" type="button">确定</button>
              </div>

              <!-- 选择器主体 -->
              <div class="tp-body">
                <!-- 小时 -->
                <div class="tp-col">
                  <div class="tp-bar"></div>
                  <div class="tp-scroll" ref="hourScrollEl" @wheel="onHourWheel">
                    <div class="tp-spacer"></div>
                    <div
                      v-for="h in 24"
                      :key="'h' + h"
                      class="tp-cell"
                      :class="{ on: tmpHour === h - 1 }"
                      @click="selectHour(h)"
                    >
                      {{ pad(h - 1) }}
                    </div>
                    <div class="tp-spacer"></div>
                  </div>
                </div>

                <span class="tp-colon">:</span>

                <!-- 分钟 -->
                <div class="tp-col">
                  <div class="tp-bar"></div>
                  <div class="tp-scroll" ref="minScrollEl" @wheel="onMinWheel">
                    <div class="tp-spacer"></div>
                    <div
                      v-for="m in 60"
                      :key="'m' + m"
                      class="tp-cell"
                      :class="{ on: tmpMin === m - 1 }"
                      @click="selectMin(m)"
                    >
                      {{ pad(m - 1) }}
                    </div>
                    <div class="tp-spacer"></div>
                  </div>
                </div>
              </div>
            </div>
          </Transition>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, nextTick, watch } from 'vue'

const props = defineProps({ modelValue: { type: String, required: true } })
const emit = defineEmits(['update:modelValue'])

const show = ref(false)
const tmpHour = ref(0)
const tmpMin = ref(0)
const hourScrollEl = ref(null)
const minScrollEl = ref(null)

const CELL_H = 36 // px per item, 匹配 CSS

function pad(n) {
  return String(n).padStart(2, '0')
}

function cancel() {
  show.value = false
}

function confirm() {
  emit('update:modelValue', pad(tmpHour.value) + ':' + pad(tmpMin.value))
  show.value = false
}

function scrollToCenter(el, index) {
  if (!el) return
  el.scrollTop = index * CELL_H
}

function selectHour(h) {
  tmpHour.value = h - 1
  scrollToCenter(hourScrollEl.value, tmpHour.value)
}

function selectMin(m) {
  tmpMin.value = m - 1
  scrollToCenter(minScrollEl.value, tmpMin.value)
}

function onHourWheel(e) {
  e.preventDefault()
  const next = tmpHour.value + Math.sign(e.deltaY)
  if (next >= 0 && next <= 23) {
    tmpHour.value = next
    scrollToCenter(hourScrollEl.value, next)
  }
}

function onMinWheel(e) {
  e.preventDefault()
  const next = tmpMin.value + Math.sign(e.deltaY)
  if (next >= 0 && next <= 59) {
    tmpMin.value = next
    scrollToCenter(minScrollEl.value, next)
  }
}

watch(show, async (v) => {
  if (v) {
    const [h, m] = props.modelValue.split(':').map(Number)
    tmpHour.value = isNaN(h) ? 7 : h
    tmpMin.value = isNaN(m) ? 0 : m
    await nextTick()
    // wait for browser layout before setting scrollTop for accurate snap
    await new Promise(r => requestAnimationFrame(r))
    scrollToCenter(hourScrollEl.value, tmpHour.value)
    scrollToCenter(minScrollEl.value, tmpMin.value)
  }
})
</script>

<style scoped>
/* 时间选择器：浮层走 .x-pop 规范，选中项 brand-soft + brand 文字，无玻璃拟态 */
/* ===== 触发按钮：跟定时页其它控件同一套尺寸/配色 ===== */
.tp-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--ctl-h);
  padding: 0 9px;
  min-width: 84px;
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  background: var(--ctl-bg);
  color: var(--text);
  font-size: var(--fs-callout);
  font-weight: 600;
  font-family: var(--font-mono);
  letter-spacing: 0.6px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: border-color var(--dur-1) var(--ease), background var(--dur-1) var(--ease);
}
.tp-trigger:hover { border-color: var(--brand-line); background: var(--ctl-bg-hover); }
.tp-chevron {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  color: var(--text-3);
}

/* ===== 遮罩（纯色压暗，不做模糊） ===== */
.tp-mask {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: color-mix(in srgb, var(--background) 84%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
}

/* ===== 弹窗 ===== */
.tp-modal {
  width: 300px;
  max-width: 90vw;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.tp-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.tp-btn {
  padding: 3px 2px;
  border: 0;
  background: none;
  color: var(--text-2);
  font-size: var(--fs-callout);
  font-family: var(--font-ui);
  cursor: pointer;
  transition: color var(--dur-1) var(--ease);
}
.tp-btn:hover { color: var(--text); }
.tp-done { color: var(--brand); font-weight: 600; }
.tp-done:hover { color: var(--brand-hover); }
.tp-title {
  font-size: var(--fs-callout);
  font-weight: 600;
  letter-spacing: var(--tr-callout);
  color: var(--text);
}

/* ===== 选择器 ===== */
.tp-body {
  display: flex;
  align-items: stretch;
  padding: 14px 0;
  position: relative;
}

.tp-col {
  flex: 1;
  position: relative;
  overflow: hidden;
  --mask-h: 16px;
}
.tp-col::before,
.tp-col::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: var(--mask-h);
  z-index: 2;
  pointer-events: none;
}
.tp-col::before { top: 0; background: linear-gradient(to bottom, var(--surface), transparent); }
.tp-col::after { bottom: 0; background: linear-gradient(to top, var(--surface), transparent); }

/* 选中高亮条：brand-soft 底 + brand 描边 */
.tp-bar {
  position: absolute;
  top: 50%;
  left: 8%;
  right: 8%;
  height: 36px;
  transform: translateY(-50%);
  background: var(--brand-soft);
  border: 1px solid var(--brand-line);
  border-radius: var(--r-sm);
  z-index: 0;
  pointer-events: none;
}

.tp-scroll {
  height: 180px;
  overflow-y: auto;
  scrollbar-width: none;
  position: relative;
  z-index: 1;
}
.tp-scroll::-webkit-scrollbar { display: none; }

.tp-spacer { height: 72px; pointer-events: none; }

.tp-cell {
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  font-weight: 500;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  cursor: pointer;
  user-select: none;
  transition: color var(--dur-1) var(--ease);
}
.tp-cell:hover { color: var(--text-2); }
.tp-cell.on { color: var(--brand); font-weight: 600; }

.tp-colon {
  display: flex;
  align-items: center;
  padding: 0 2px;
  margin-top: -6px;
  font-size: 18px;
  font-weight: 600;
  font-family: var(--font-mono);
  color: var(--text-3);
}

/* ===== 过渡动画 ===== */
.tp-fade-enter-active,
.tp-fade-leave-active { transition: opacity var(--dur-2) var(--ease); }
.tp-fade-enter-from,
.tp-fade-leave-to { opacity: 0; }

.tp-pop-enter-active { transition: transform var(--dur-2) var(--ease), opacity var(--dur-1) var(--ease); }
.tp-pop-leave-active { transition: transform var(--dur-1) ease-in, opacity var(--dur-1) ease-in; }
.tp-pop-enter-from { transform: scale(0.94) translateY(10px); opacity: 0; }
.tp-pop-leave-to { transform: scale(0.97); opacity: 0; }
</style>
