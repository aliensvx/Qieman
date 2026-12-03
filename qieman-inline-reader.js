// ==UserScript==
// @name         且慢小组 · 原地阅读全文
// @namespace    qieman-inline-reader
// @version      1.0.1
// @description  点击小组动态中的“全文”，在原摘要处展开帖子，保留图片和评论。
// @match        https://qieman.com/*
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const fullButton = '.content-item [role="button"][aria-label="全文"]';
    const states = new WeakMap();

    function compact(text) {
        return text.replace(/\s+/gu, '');
    }

    function readBody(doc, postId, prefix) {
        const post = doc.getElementById(postId);
        if (!post || !post.closest('#content-detail-container')) return '';

        // 只在这条帖子的正文中匹配摘要，避免把作者信息、引用帖或评论带进列表。
        for (const block of post.querySelectorAll('.line-break > .content-item')) {
            if (block.closest('[id]') !== post || block.querySelector('[aria-label="全文"]')) continue;
            const text = block.innerText.trim();
            const normalized = compact(text);
            if (normalized.startsWith(prefix) && normalized.length > prefix.length) return text;
        }
        return '';
    }

    function loadBody(url, postId, prefix) {
        return new Promise((resolve, reject) => {
            // 详情页由网站脚本渲染。让它按当前登录状态加载，拿到正文即移除。
            const frame = document.createElement('iframe');
            frame.title = '加载且慢帖子正文';
            frame.tabIndex = -1;
            frame.setAttribute('aria-hidden', 'true');
            frame.style.cssText = 'position:fixed;top:0;left:-10000px;width:800px;height:600px;opacity:0;pointer-events:none;border:0';
            let finished = false;

            function finish(text) {
                if (finished) return;
                finished = true;
                clearInterval(poll);
                clearTimeout(timeout);
                frame.onload = null;
                frame.remove();
                if (text) resolve(text);
                else reject(new Error('未能读取帖子正文'));
            }

            function check() {
                const doc = frame.contentDocument;
                if (doc) {
                    const text = readBody(doc, postId, prefix);
                    if (text) finish(text);
                }
            }

            const poll = setInterval(check, 250);
            const timeout = setTimeout(() => finish(''), 20000);
            frame.onload = check;
            frame.src = url;
            document.body.append(frame);
        });
    }

    function makeButton(label, onClick) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.style.cssText = 'color:#236eb4;background:none;border:0;padding:2px 0;font:inherit;cursor:pointer';
        button.addEventListener('click', onClick);
        return button;
    }

    async function expand(trigger, preview, postId) {
        const range = document.createRange();
        range.selectNodeContents(preview);
        range.setEndBefore(trigger);
        const prefix = compact(range.toString()).replace(/(?:\.{2,}|…+)$/u, '');
        let state = states.get(preview);
        if (!state || state.postId !== postId || state.prefix !== prefix) {
            state?.panel?.remove();
            state = { postId, prefix, text: '', panel: null, loading: false };
            states.set(preview, state);
        }
        if (state.loading) return;

        // 普通点击卡片会打开详情，只隔离这个阅读区域里的点击。
        state.panel?.remove();
        const originalBody = trigger.parentElement;
        const panel = originalBody.cloneNode(false);
        panel.removeAttribute('id');
        panel.addEventListener('click', event => event.stopPropagation());
        preview.after(panel);
        state.panel = panel;
        const url = new URL('/content/content-detail', location.origin);
        url.searchParams.set('postId', postId);
        if (!state.text) {
            state.loading = true;
            panel.setAttribute('role', 'status');
            panel.textContent = '正在加载全文…';
            try {
                state.text = await loadBody(url.href, postId, prefix);
            } catch {
                if (!preview.isConnected || states.get(preview) !== state) {
                    panel.remove();
                    return;
                }
                const original = document.createElement('a');
                original.href = url.href;
                original.target = '_blank';
                original.rel = 'noopener';
                original.textContent = '打开原帖';
                panel.replaceChildren('全文加载失败，可再点“全文”重试，或', original, '。');
                return;
            } finally {
                state.loading = false;
            }
        }
        if (!preview.isConnected || !trigger.isConnected || states.get(preview) !== state ||
            preview.closest('[id]')?.id !== postId) {
            panel.remove();
            return;
        }

        panel.removeAttribute('role');
        // 将全文放回摘要文字所在层，沿用原生字色、对齐、行距和换行规则。
        originalBody.before(panel);
        panel.style.cursor = 'text';
        panel.style.userSelect = 'text';
        const display = originalBody.style.getPropertyValue('display');
        const priority = originalBody.style.getPropertyPriority('display');
        originalBody.style.setProperty('display', 'none', 'important');
        const collapse = makeButton('收起全文', () => {
            panel.remove();
            state.panel = null;
            if (display) originalBody.style.setProperty('display', display, priority);
            else originalBody.style.removeProperty('display');
            trigger.focus({ preventScroll: true });
            const rect = preview.getBoundingClientRect();
            if (rect.bottom < 0 || rect.top >= window.innerHeight) {
                preview.scrollIntoView({ block: 'center' });
            }
        });
        collapse.style.display = 'block';
        panel.replaceChildren(state.text, collapse);
    }

    function onActivate(event) {
        if (!/^\/content\/group-detail\/[^/]+\/?$/.test(location.pathname)) return;
        if (event.type === 'keydown') {
            if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
        } else if (event.button !== 0) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const trigger = event.target instanceof Element && event.target.closest(fullButton);
        if (!trigger) return;
        const preview = trigger.closest('.content-item');
        const postId = preview.closest('[id]')?.id;
        if (!/^\d+$/.test(postId || '')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void expand(trigger, preview, postId);
    }

    // 事件委托同时覆盖滚动加载的新帖子和站内切换后进入的小组页。
    window.addEventListener('click', onActivate, true);
    window.addEventListener('keydown', onActivate, true);
})();
