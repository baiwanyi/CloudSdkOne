/**
 * 应用生命周期测试：覆盖实例销毁时对会话与实时频道的联动清理。
 * 复用约定：通过 mock cloudbase.init 注入带 realtime/auth 的桩 app，不访问真实环境。
 * 关键约束：destroy 必须先清理频道再置空 app，且任一清理失败都不阻断销毁。
 */
import { describe, expect, it, vi } from 'vitest'
import { CloudBaseApp } from '../core'

const removeAllChannels = vi.fn(() => Promise.resolve(['ok']))
const signOut = vi.fn(() => Promise.resolve())
const realtime = vi.fn(() => ({ removeAllChannels }))

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({ auth: () => ({ signOut }), realtime }),
        getCloudbaseContext: () => ({}),
    },
}))

describe('CloudBaseApp.destroy 联动清理', () => {
    it('销毁时登出并移除全部实时频道', async () => {
        removeAllChannels.mockClear()
        signOut.mockClear()
        const app = CloudBaseApp.getInstance({ env: 'lifecycle-env-1' })
        expect(app.getRawAppSync()).not.toBeNull()

        await app.destroy()

        expect(signOut).toHaveBeenCalledTimes(1)
        expect(realtime).toHaveBeenCalledTimes(1)
        expect(removeAllChannels).toHaveBeenCalledTimes(1)
        expect(app.getRawAppSync()).toBeNull()
    })

    it('频道清理抛错时仍完成销毁', async () => {
        removeAllChannels.mockImplementationOnce(() => { throw new Error('清理失败') })
        const app = CloudBaseApp.getInstance({ env: 'lifecycle-env-2' })

        await expect(app.destroy()).resolves.toBeUndefined()
        expect(app.getRawAppSync()).toBeNull()
    })
})
