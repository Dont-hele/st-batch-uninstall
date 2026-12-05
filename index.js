import { getRequestHeaders, saveSettings } from '/script.js';
import { isAdmin } from '/scripts/user.js';
import * as extensions from '/scripts/extensions.js';

const ownFolder = decodeURIComponent(new URL('.', import.meta.url).pathname.split('/').at(-2));
const dialog = document.createElement('dialog');
dialog.id = 'st-batch-uninstall';
dialog.setAttribute('aria-labelledby', 'sbu-title');
dialog.innerHTML = `<h3 id="sbu-title">批量卸载扩展</h3><p aria-live="polite"></p>
    <div class="sbu-list"></div><footer></footer>`;
const message = dialog.querySelector('p');
const list = dialog.querySelector('.sbu-list');
const actions = dialog.querySelector('footer');
let busy = false;

function button(label, listener) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'menu_button';
    element.textContent = label;
    element.addEventListener('click', listener);
    return element;
}

async function discover() {
    const response = await fetch('/api/extensions/discover', { cache: 'no-store' });
    if (!response.ok) throw new Error('无法读取扩展列表（HTTP ' + response.status + '）');
    const entries = await response.json();
    if (!Array.isArray(entries)) throw new Error('扩展列表格式异常');
    return entries.flatMap(({ name, type }) => {
        if (typeof name !== 'string' || !name.startsWith('third-party/')) return [];
        const folder = name.slice('third-party/'.length);
        // Only names that survive the server's filename sanitization unchanged.
        if (!folder || /[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/u.test(folder) ||
            /[. ]$/.test(folder) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(folder) ||
            new TextEncoder().encode(folder).length > 255 ||
            folder.toLowerCase() === ownFolder.toLowerCase()) return [];
        if (type !== 'local' && !(type === 'global' && isAdmin())) return [];
        const title = extensions.getExtensionManifest?.(name)?.display_name || folder;
        return [{ name, folder, type, title }];
    });
}

function describe(item) {
    const title = item.title === item.folder ? item.folder : item.title + ' · ' + item.folder;
    return title + (item.type === 'global' ? '（全局，影响所有用户）' : '（当前用户）');
}

function statusBadge(item) {
    const disabled = extensions.extension_settings.disabledExtensions.includes(item.name);
    const badge = document.createElement('span');
    badge.className = disabled ? 'sbu-status sbu-disabled' : 'sbu-status sbu-enabled';
    badge.textContent = disabled ? '未启用' : '已启用';
    return badge;
}

function showRows(lines) {
    list.replaceChildren(...lines.map(line => {
        const row = document.createElement('div');
        row.textContent = line;
        return row;
    }));
    list.scrollTop = 0;
}

function selectItems(items, selected = new Set()) {
    message.textContent = items.length ? '勾选要卸载的第三方扩展。' : '没有可卸载的第三方扩展。';
    const review = button('', () => {
        const chosen = items.filter(item => selected.has(item));
        message.textContent = '确认删除以下 ' + chosen.length + ' 个扩展的安装目录？';
        list.replaceChildren(...chosen.map(item => {
            const row = document.createElement('div');
            row.append(statusBadge(item), document.createTextNode(describe(item)));
            return row;
        }));
        list.scrollTop = 0;
        actions.replaceChildren(button('返回修改', () => selectItems(items, selected)),
            button('确认卸载', () => run(chosen)));
    });
    function update() {
        review.textContent = '卸载所选（' + selected.size + '）';
        review.disabled = !selected.size;
    }
    list.replaceChildren(...items.map(item => {
        const row = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = selected.has(item);
        box.addEventListener('change', () => {
            if (box.checked) selected.add(item);
            else selected.delete(item);
            update();
        });
        row.append(box, statusBadge(item), document.createTextNode(describe(item)));
        return row;
    }));
    actions.replaceChildren(button('关闭', () => dialog.close()), review);
    update();
}

async function removeItem(item) {
    const base = new URL('/scripts/extensions/third-party/' + encodeURIComponent(item.folder) + '/', location.origin);
    const manifestResponse = await fetch(new URL('manifest.json', base), { cache: 'no-store' });
    if (!manifestResponse.ok) throw new Error('读取扩展清单失败（HTTP ' + manifestResponse.status + '）');
    const manifest = await manifestResponse.json();
    const hook = manifest.hooks?.delete;
    if (hook && !item.hookDone) {
        const moduleUrl = new URL(manifest.js, base);
        if (!moduleUrl.href.startsWith(base.href)) throw new Error('卸载回调路径异常');
        const module = await import(moduleUrl.href);
        await module[hook]();
        item.hookDone = true;
        await saveSettings();
    }
    const response = await fetch('/api/extensions/delete', {
        method: 'POST', headers: getRequestHeaders(),
        body: JSON.stringify({ extensionName: item.folder, global: item.type === 'global' }),
    });
    if (!response.ok || response.redirected) throw new Error('删除失败（HTTP ' + response.status + '）');
}

async function run(items) {
    if (busy) return;
    busy = true;
    actions.replaceChildren();
    list.replaceChildren();
    const failed = [];
    try {
        const current = await discover();
        for (const [index, item] of items.entries()) {
            message.textContent = '正在卸载 ' + (index + 1) + '/' + items.length + ' · ' + item.title;
            const row = document.createElement('div');
            try {
                if (current.some(entry => entry.name === item.name && entry.type === item.type)) {
                    await removeItem(item);
                    row.textContent = '已卸载 · ' + describe(item);
                } else {
                    row.textContent = '已跳过（当前可卸载列表中已无此项）· ' + describe(item);
                }
            } catch (error) {
                failed.push(item);
                row.textContent = describe(item) + ' · ' + error.message;
            }
            list.append(row);
        }
    } catch (error) {
        showRows([error.message]);
        failed.push(...items);
    } finally {
        busy = false;
    }
    if (!failed.length) {
        location.reload();
        return;
    }
    message.textContent = '有 ' + failed.length + ' 项未完成。';
    actions.replaceChildren(button('重试未完成项', () => run(failed)),
        button('完成并刷新', () => location.reload()));
}

async function openPanel() {
    if (dialog.open) return;
    document.body.append(dialog);
    dialog.showModal();
    message.textContent = '正在读取扩展列表…';
    list.replaceChildren();
    actions.replaceChildren();
    busy = true;
    try {
        const items = await discover();
        selectItems(items.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN')));
    } catch (error) {
        message.textContent = error.message;
        actions.replaceChildren(button('关闭', () => dialog.close()));
    } finally {
        busy = false;
    }
}
dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

function installEntry(panel) {
    if (panel.querySelector('.sbu-open')) return;
    const entry = button('批量卸载', openPanel);
    entry.classList.add('sbu-open');
    const toolbar = panel.querySelector('.third_party_toolbar');
    if (toolbar) toolbar.prepend(entry);
    else panel.prepend(entry);
}

function init() {
    // The manager is created afresh each time it opens.
    document.querySelectorAll('.extensions_info').forEach(installEntry);
    new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (node.matches('.extensions_info')) installEntry(node);
            else if (node.matches('dialog, .popup, .popup-content') || node.querySelector('dialog, .extensions_info')) {
                node.querySelectorAll('.extensions_info').forEach(installEntry);
            }
        }
    }).observe(document.body, { childList: true, subtree: true });
}
init();
