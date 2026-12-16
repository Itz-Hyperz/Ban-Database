"use strict";

const admin = document.querySelector('.program-admin');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function setUpTabs(tabs) {
    const links = Array.from(tabs.querySelectorAll('a'));
    const panels = links.map(link => document.getElementById(link.hash.slice(1)));
    const pill = tabs.querySelector('.program-admin-pill');
    let active = location.hash === '#activity' ? 1 : 0;
    let animation;

    function bounds(link) {
        return { left: link.offsetLeft, right: link.offsetLeft + link.offsetWidth, top: link.offsetTop, height: link.offsetHeight };
    }

    function transform(box) {
        return 'translate(' + box.left + 'px,' + box.top + 'px) scale(' +
            (box.right - box.left) / tabs.clientWidth + ',' + box.height / tabs.clientHeight + ')';
    }

    function select(index, animate = false) {
        const before = bounds(links[active]);
        const after = bounds(links[index]);
        const movingRight = after.left > before.left;
        const lead = { ...after, left: movingRight ? before.left : after.left, right: movingRight ? after.right : before.right };
        animation?.cancel();
        pill.style.transform = transform(after);
        if (animate && index !== active && !reducedMotion.matches) {
            animation = pill.animate([
                { transform: transform(before) },
                { transform: transform(lead), offset: .49 },
                { transform: transform(after) }
            ], { duration: 270, easing: 'cubic-bezier(.24,.72,.27,1)' });
        }
        active = index;
        links.forEach((link, i) => {
            const selected = i === index;
            link.setAttribute('aria-selected', String(selected));
            link.tabIndex = selected ? 0 : -1;
            panels[i].hidden = !selected;
        });
    }

    function navigate(index) {
        select(index, true);
        history.replaceState(null, '', links[index].hash);
        links[index].focus();
    }

    tabs.setAttribute('role', 'tablist');
    links.forEach((link, index) => {
        link.setAttribute('role', 'tab');
        link.setAttribute('aria-controls', panels[index].id);
        panels[index].setAttribute('role', 'tabpanel');
        panels[index].setAttribute('aria-labelledby', link.id);
        link.addEventListener('click', event => {
            event.preventDefault();
            navigate(index);
        });
        link.addEventListener('keydown', event => {
            const shortcuts = { ArrowLeft: (index + links.length - 1) % links.length, ArrowRight: (index + 1) % links.length, Home: 0, End: links.length - 1 };
            if (!(event.key in shortcuts)) return;
            event.preventDefault();
            navigate(shortcuts[event.key]);
        });
    });
    tabs.hidden = false;
    select(active);
    new ResizeObserver(() => select(active)).observe(tabs);
    window.addEventListener('hashchange', () => select(location.hash === '#activity' ? 1 : 0, true));
}

function setUpRemoval(form, dialog) {
    if (typeof dialog.showModal !== 'function') return;
    const trigger = form.querySelector('button[value="status"]');
    const hold = dialog.querySelector('[data-remove-hold]');
    const cancel = dialog.querySelector('[data-remove-cancel]');
    const alternative = dialog.querySelector('details');
    const checkbox = dialog.querySelector('[data-remove-check]');
    const submit = dialog.querySelector('[data-remove-submit]');
    let authorized = false;
    let frame;

    function release() {
        cancelAnimationFrame(frame);
        frame = undefined;
        delete hold.dataset.holding;
        hold.style.removeProperty('--hold-progress');
    }

    function confirmRemoval() {
        release();
        authorized = true;
        form.elements.confirm.checked = true;
        dialog.close();
        form.requestSubmit(trigger);
    }

    function startHold() {
        if (frame !== undefined) return;
        const started = performance.now();
        hold.dataset.holding = '';
        function tick(now) {
            const progress = Math.max(0, Math.min((now - started) / 1000, 1));
            hold.style.setProperty('--hold-progress', progress);
            if (progress === 1) confirmRemoval();
            else frame = requestAnimationFrame(tick);
        }
        frame = requestAnimationFrame(tick);
    }

    form.addEventListener('submit', event => {
        if (form.elements.status.value !== 'removed') return;
        if (authorized) {
            authorized = false;
            return;
        }
        event.preventDefault();
        alternative.open = false;
        checkbox.checked = false;
        submit.disabled = true;
        dialog.showModal();
        const origin = trigger.getBoundingClientRect();
        const box = dialog.getBoundingClientRect();
        const offset = (from, to) => Math.max(-26, Math.min(26, (from - to) * .14)) + 'px';
        dialog.style.setProperty('--open-x', offset(origin.left + origin.width / 2, box.left + box.width / 2));
        dialog.style.setProperty('--open-y', offset(origin.top + origin.height / 2, box.top + box.height / 2));
    });
    hold.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary) return;
        hold.setPointerCapture(event.pointerId);
        startHold();
    });
    hold.addEventListener('pointermove', event => {
        if (frame === undefined) return;
        const box = hold.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) release();
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave', 'blur']) {
        hold.addEventListener(event, release);
    }
    const holdKey = event => event.key === ' ' || event.key === 'Enter';
    hold.addEventListener('keydown', event => {
        if (!holdKey(event)) return;
        event.preventDefault();
        if (!event.repeat) startHold();
    });
    hold.addEventListener('keyup', event => {
        if (!holdKey(event)) return;
        event.preventDefault();
        release();
    });
    hold.addEventListener('click', event => {
        if (event.detail !== 0 || !dialog.open) return;
        alternative.open = true;
        checkbox.focus();
    });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', release);
    dialog.addEventListener('close', release);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
    checkbox.addEventListener('change', () => { submit.disabled = !checkbox.checked; });
    submit.addEventListener('click', () => { if (checkbox.checked) confirmRemoval(); });
}

if (admin) {
    const registration = admin.querySelector('[data-affiliate-form]');
    const tabs = admin.querySelector('[data-admin-tabs]');
    const removeDialog = admin.querySelector('[data-remove-dialog]');
    if (tabs) setUpTabs(tabs);
    if (removeDialog) setUpRemoval(document.getElementById('organization-status-form'), removeDialog);
    if (registration) {
        if (location.hash === '#add-affiliate') registration.open = true;
        admin.querySelector('a[href="#add-affiliate"]').addEventListener('click', () => { registration.open = true; });
    }

    for (const input of admin.querySelectorAll('.program-admin-switch input')) {
        input.addEventListener('change', () => { input.dataset.toggled = input.checked ? 'on' : 'off'; });
    }

    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
    for (const action of admin.querySelectorAll('[data-magnetic]')) {
        action.addEventListener('pointermove', event => {
            if (!finePointer.matches || reducedMotion.matches || event.pointerType !== 'mouse') return;
            const box = action.getBoundingClientRect();
            const offset = (position, center) => Math.max(-1, Math.min(1, (position - center) / 36));
            const x = offset(event.clientX, box.left + box.width / 2);
            const y = offset(event.clientY, box.top + box.height / 2);
            action.style.setProperty('--magnet-x', (x * 3) + 'px');
            action.style.setProperty('--magnet-y', (y * 2) + 'px');
            action.style.setProperty('--label-x', (x * 2) + 'px');
            action.style.setProperty('--label-y', y + 'px');
        });
        action.addEventListener('pointerleave', () => {
            for (const property of ['--magnet-x', '--magnet-y', '--label-x', '--label-y']) action.style.removeProperty(property);
        });
    }

    const pending = new Map();
    admin.addEventListener('submit', event => {
        if (event.defaultPrevented || !event.submitter?.matches('[data-progress]')) return;
        const button = event.submitter;
        if (pending.has(event.target)) {
            event.preventDefault();
            return;
        }
        const label = button.querySelector('span');
        pending.set(event.target, { button, label, original: label.textContent });
        button.setAttribute('aria-busy', 'true');
        label.textContent = 'Saving…';
    });
    window.addEventListener('pageshow', () => {
        for (const { button, label, original } of pending.values()) {
            label.textContent = original;
            button.removeAttribute('aria-busy');
        }
        pending.clear();
    });
}
