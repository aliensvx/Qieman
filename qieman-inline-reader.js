// ==UserScript==
// @name         且慢小组 · 原地阅读全文
// @namespace    qieman-inline-reader
// @version      1.1.0
// @description  在且慢小组动态中原地展开全文、预览配图和切换同帖图片。
// @match        https://qieman.com/*
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const fullButton = '.content-item [role="button"][aria-label="全文"]';
    const photoSelector = 'img.image-item, img.image-item-detail';
    const states = new WeakMap();
    const photoCache = new WeakMap();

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

    function detailUrl(postId) {
        const url = new URL('/content/content-detail', location.origin);
        url.searchParams.set('postId', postId);
        return url.href;
    }

    function loadDetail(url, read, signal) {
        return new Promise((resolve, reject) => {
            // 详情页由网站脚本渲染。按当前登录状态加载，读取所需内容后移除。
            const frame = document.createElement('iframe');
            frame.title = '加载且慢帖子';
            frame.tabIndex = -1;
            frame.setAttribute('aria-hidden', 'true');
            frame.style.cssText = 'position:fixed;top:0;left:-10000px;width:800px;height:600px;opacity:0;pointer-events:none;border:0';
            let finished = false;

            function finish(result) {
                if (finished) return;
                finished = true;
                clearInterval(poll);
                clearTimeout(timeout);
                signal?.removeEventListener('abort', cancel);
                frame.onload = null;
                frame.remove();
                if (result) resolve(result);
                else reject(new Error('未能读取帖子内容'));
            }

            function check() {
                const doc = frame.contentDocument;
                if (doc) {
                    const result = read(doc);
                    if (result) finish(result);
                }
            }

            const cancel = () => finish(null);
            const poll = setInterval(check, 250);
            const timeout = setTimeout(cancel, 20000);
            signal?.addEventListener('abort', cancel, { once: true });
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
        const url = detailUrl(postId);
        if (!state.text) {
            state.loading = true;
            panel.setAttribute('role', 'status');
            panel.textContent = '正在加载全文…';
            try {
                state.text = await loadDetail(url, doc => readBody(doc, postId, prefix));
            } catch {
                if (!preview.isConnected || states.get(preview) !== state) {
                    panel.remove();
                    return;
                }
                const original = document.createElement('a');
                original.href = url;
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

    // 列表和详情页的图片处理参数不同。只按同一帖子、同一资源匹配大图。
    function photoKey(src) {
        return src.split(/[?#]/, 1)[0];
    }

    function readPhotos(doc, postId, photos) {
        const post = doc.getElementById(postId);
        if (!post?.closest('#content-detail-container')) return null;
        const sources = new Map();
        for (const image of post.querySelectorAll('img.image-item-detail')) {
            if (image.closest('[id]') !== post) continue;
            const src = image.currentSrc || image.src;
            if (src) sources.set(photoKey(src), src);
        }
        return photos.every(photo => sources.has(photo.key)) ? sources : null;
    }

    function showPhotos(selected, postId) {
        const gallery = selected.parentElement;
        const photos = [];
        for (const image of gallery.querySelectorAll(photoSelector)) {
            const src = image.currentSrc || image.src;
            if (src) photos.push({ image, src, key: photoKey(src) });
        }
        let index = photos.findIndex(photo => photo.image === selected);
        if (index < 0) return;

        const dialog = document.createElement('dialog');
        dialog.className = 'qm-photo-viewer';
        dialog.setAttribute('aria-label', '帖子图片预览');
        const style = document.createElement('style');
        style.textContent = `
            dialog.qm-photo-viewer {
                position: fixed; inset: 0; width: 100%; height: 100%;
                max-width: none; max-height: none; margin: 0; padding: 0; border: 0;
                overflow: hidden; background: rgba(10, 12, 16, .94); color: white;
            }
            .qm-photo-viewer .qm-stage {
                position: absolute; inset: 0; display: flex; overflow: auto;
                overscroll-behavior: contain; cursor: zoom-out;
            }
            .qm-photo-viewer .qm-stage img {
                display: block; flex: none; margin: auto; width: auto; height: auto;
                max-width: 100%; max-height: 100%; cursor: zoom-in; border-radius: 0;
            }
            .qm-photo-viewer .qm-stage img.qm-original {
                max-width: none; max-height: none; cursor: zoom-out;
            }
            .qm-photo-viewer button, .qm-photo-viewer output {
                position: absolute; background: rgba(0, 0, 0, .62); color: white;
                padding: 0; border: 0; border-radius: 24px; text-align: center;
            }
            .qm-photo-viewer button {
                width: 44px; height: 44px; font: 32px/44px sans-serif; cursor: pointer;
            }
            .qm-photo-viewer button:hover { background: rgba(60, 60, 60, .9); }
            .qm-photo-viewer button:focus-visible { outline: 2px solid white; }
            .qm-photo-viewer output {
                top: 12px; left: 50%; transform: translateX(-50%); padding: 5px 12px;
                font: 14px/22px sans-serif; pointer-events: none;
            }
            .qm-photo-viewer output:empty { display: none; }
        `;
        const stage = document.createElement('div');
        stage.className = 'qm-stage';
        const picture = document.createElement('img');
        const status = document.createElement('output');
        const controller = new AbortController();
        stage.append(picture);
        dialog.append(style, stage, status);

        function control(label, symbol, position, action) {
            const button = document.createElement('button');
            button.type = 'button';
            button.title = label;
            button.setAttribute('aria-label', label);
            button.textContent = symbol;
            button.style.cssText = position;
            button.addEventListener('click', action);
            dialog.append(button);
        }

        function displayPhoto(offset) {
            index = (index + offset + photos.length) % photos.length;
            const photo = photos[index];
            const count = photos.length > 1 ? (index + 1) + ' / ' + photos.length : '';
            status.textContent = count;
            picture.alt = photo.image.alt || '帖子配图 ' + (index + 1);
            picture.classList.remove('qm-original');
            stage.scrollTo(0, 0);
            picture.onerror = () => {
                if (picture.src !== photo.src) picture.src = photo.src;
                else status.textContent = '图片加载失败';
            };
            picture.onload = () => { status.textContent = count; };
            picture.src = photoCache.get(gallery)?.get(photo.key) || photo.src;
        }

        control('关闭预览 (Esc)', '×', 'top:12px;right:16px', () => dialog.close());
        if (photos.length > 1) {
            control('上一张', '‹', 'left:12px;top:calc(50% - 22px)', () => displayPhoto(-1));
            control('下一张', '›', 'right:16px;top:calc(50% - 22px)', () => displayPhoto(1));
        }
        dialog.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                dialog.close();
            } else if (photos.length > 1 && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
                event.preventDefault();
                event.stopPropagation();
                displayPhoto(event.key === 'ArrowLeft' ? -1 : 1);
            }
        });
        stage.addEventListener('click', event => {
            if (event.target === stage) {
                dialog.close();
                return;
            }
            const rect = picture.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            if (picture.classList.toggle('qm-original')) {
                // 放大长截图时，把点击的内容移到视口中央。
                const x = (event.clientX - rect.left) / rect.width;
                const y = (event.clientY - rect.top) / rect.height;
                stage.scrollTo(x * picture.width - stage.clientWidth / 2,
                    y * picture.height - stage.clientHeight / 2);
            }
        });
        dialog.addEventListener('close', () => {
            controller.abort();
            dialog.remove();
        }, { once: true });

        document.body.append(dialog);
        dialog.showModal();
        displayPhoto(0);

        // 先显示列表中的图片。详情图未就绪或加载失败时仍能看图、切换和关闭。
        if (photos.every(photo => photoCache.get(gallery)?.has(photo.key))) return;
        loadDetail(detailUrl(postId), doc => readPhotos(doc, postId, photos), controller.signal)
            .then(sources => {
                if (!dialog.open) return;
                photoCache.set(gallery, sources);
                const src = sources.get(photos[index].key);
                if (src !== picture.src) picture.src = src;
            })
            .catch(() => { /* 关闭预览或详情超时，保留列表图。 */ });
    }

    function onActivate(event) {
        if (!/^\/content\/group-detail\/[^/]+\/?$/.test(location.pathname)) return;
        if (event.type === 'keydown') {
            if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
        } else if (event.button !== 0) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (!(event.target instanceof Element)) return;
        const photo = event.target.closest(photoSelector);
        if (photo && (photo.currentSrc || photo.src)) {
            const postId = photo.closest('[id]')?.id;
            if (!/^\d+$/.test(postId || '')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            showPhotos(photo, postId);
            return;
        }
        const trigger = event.target.closest(fullButton);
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
