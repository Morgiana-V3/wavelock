<template>
  <Dialog
    title="手机调试"
    is-wide
    hint="同一可信局域网内扫码，一次只配对一台设备。换设备前先关闭共享。"
    @close="emit('close')"
  >
    <section class="view--mobile-connect">
      <div class="container">
        <div
          v-if="mobile"
          class="screen"
        >
          <img
            v-if="mobile.qr"
            :src="mobile.qr"
            class="qr-img"
            width="320"
            height="320"
            alt="本次会话的一次性配对二维码"
          />
          <CircleCheck
            v-else
            :size="34"
          />
          <span class="address">
            {{ mobile.origin }}
          </span>
        </div>
        <div class="instruction">
          <p v-if="!target?.isLocal">请先在「独立窗口」结束当前独立调试，再打开本地网页。</p>
          <template v-else>
            <span
              v-if="mobile"
              class="tag"
            >
              {{ status }}
            </span>
            <template v-if="!mobile">
              <div class="field">
                <label for="local-address">局域网地址</label>
                <div class="address-operation">
                  <select
                    id="local-address"
                    v-model="address"
                    class="input form--select"
                    :disabled="!addresses.length"
                  >
                    <option
                      class="option"
                      v-for="item in addresses"
                      :key="item.ip"
                      :value="item.ip"
                    >
                      {{ item.ip }} · {{ item.name }}
                    </option>
                    <option
                      class="option"
                      v-if="!addresses.length"
                      value=""
                    >
                      未发现可用的局域网地址
                    </option>
                  </select>
                  <button
                    class="refresh-btn"
                    data-tip="刷新网卡"
                    aria-label="刷新网卡"
                    :disabled="isBusy"
                    @click="refresh"
                  >
                    <RefreshCw :size="17" />
                  </button>
                </div>
              </div>
              <button
                class="start-btn"
                :disabled="!address || isBusy"
                @click="run({ kind: 'connect', address })"
              >
                <QrCode :size="16" />
                开启共享并生成二维码
              </button>
            </template>
            <div
              v-else
              class="operation"
            >
              <button
                v-if="mobile.isPaired"
                class="start-btn"
                @click="emit('close')"
              >
                查看网络请求
              </button>
              <button
                class="stop-btn"
                :disabled="isBusy"
                @click="run({ kind: 'disconnect' })"
              >
                关闭共享
              </button>
            </div>
            <p class="tip">
              <Info :size="14" />
              明文 HTTP 共享，仅使用测试数据。
            </p>
          </template>
        </div>
      </div>
    </section>
  </Dialog>
</template>
<script lang="ts" setup>
/** 明确开启共享后才展示配对码，已连接的设备不再暴露二维码。 */
import { computed, ref, watch } from 'vue'
import { CircleCheck, Info, QrCode, RefreshCw } from 'lucide-vue-next'
import Dialog from '@/renderer/component/Dialog.vue'
import { workbench } from '@/renderer/store/workbench'
import { toast } from '@/renderer/component/Toast'

const emit = defineEmits<{ close: [] }>()
const { state, target, run, isBusy } = workbench
const addresses = computed(() => state.value?.addresses ?? [])
const address = ref(addresses.value[0]?.ip ?? '')
watch(addresses, (items) => {
  if (!items.some((item) => item.ip === address.value)) {
    address.value = items[0]?.ip ?? ''
  }
})
const refresh = async () => {
  if (await run({ kind: 'interfaces' })) {
    toast('已刷新网卡。')
  }
}
const mobile = computed(() => state.value?.mobile)
const status = computed(() => {
  if (mobile.value?.isPaired) return '已配对'
  return mobile.value ? '等待扫码' : '未共享'
})
</script>
<style lang="less" scoped>
.view--mobile-connect {
  .tag {
    .label-tag();
  }
  .container {
    display: flex;
    align-items: flex-start;
    gap: 32px;
    padding-block: 6px;
  }

  .screen {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    flex: 0 0 205px;
    min-width: 0;

    .qr-img {
      width: 200px;
      height: auto;
      border: var(--hairline);
      border-radius: 12px;
    }

    .address {
      font: 12px/1.5 var(--mono);
      color: var(--muted);
      overflow-wrap: anywhere;
    }
  }

  .instruction {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 9px;
    flex: 1;
    min-width: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--muted);

    .tip {
      display: flex;
      align-items: flex-start;
      gap: 7px;
      margin-top: 10px;
      font-size: 12px;

      svg {
        margin-top: 3px;
      }
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 7px;
      width: 100%;
      margin-bottom: 8px;
      font: 500 13px/1.5 var(--body);
      color: var(--text);

      .address-operation {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .refresh-btn {
        .secondary();
        flex-shrink: 0;
        width: 37px;
        height: 37px;
      }

      .input {
        .input-box();
      }
    }

    .operation {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 12px;
    }

    .start-btn {
      .primary();
      min-height: 35px;
    }

    .stop-btn {
      .secondary();
    }
  }
}
</style>
