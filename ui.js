// ui.js - 사이드바 화면 렌더링(3-Tier), 하이라이트, 점선 표시 및 수정사항 자동 저장
import { extension_settings } from "../../../extensions.js";
import { saveChatConditional, setExtensionPrompt, extension_prompt_types } from "../../../../script.js";
import {
    extensionName,
    PROMPT_KEY,
    runtime,
    ensureSettings,
    getChatGMData,
    isRoomEnabled,
    unhideRangeAndDivider
} from "./state.js";
import { computeVector, injectMemoryPrompt } from "./api.js";

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export function syncSidebarToViewport() {
    const sidebar = document.getElementById("gm-sidebar");
    if (!sidebar) return;
    if (window.visualViewport) {
        const vv = window.visualViewport;
        sidebar.style.top = `${vv.offsetTop}px`;
        sidebar.style.height = `${vv.height}px`;
    } else {
        sidebar.style.top = "0px";
        sidebar.style.height = "100dvh";
    }
}

export function loadSettingsUI() {
    const s = ensureSettings();
    $("#gm_enabled").prop("checked", s.enabled);
    $("#gm_api_url").val(s.api_url);
    $("#gm_api_key").val(s.api_key);
    $("#gm_model").val(s.model);
    $("#gm_chunk_size").val(s.chunk_size);
    $("#gm_buffer_size").val(s.buffer_size);
    $("#gm_consolidate_count").val(s.consolidate_count);
    $("#gm_recall_top_k").val(s.recall_top_k);
    $("#gm_embed_model").val(s.embed_model);
    $("#gm_auto_detect_events").prop("checked", s.auto_detect_events);
}

export function injectSceneButtons() {
    $("#chat .mes").each(function () {
        if ($(this).find(".gm-scene-btn").length > 0) return;

        const btnHtml = `
            <div class="mes_button gm-scene-btn gm-set-start" title="GM: 여기부터 요약 시작">&lt;</div>
            <div class="mes_button gm-scene-btn gm-set-end" title="GM: 여기까지 요약 끝">&gt;</div>
        `;

        const extraMenu = $(this).find(".extraMesButtons");
        if (extraMenu.length > 0) {
            extraMenu.prepend(btnHtml);
        }
    });
}

export function updateRangeHighlight() {
    $("#chat .mes").removeClass("gm-range-start gm-range-end gm-in-range");

    const sIdx = runtime.selectedStartIdx;
    const eIdx = runtime.selectedEndIdx;

    if (sIdx !== null) {
        $("#gm-start-turn").val(sIdx);
        $(`#chat .mes[mesid="${sIdx}"]`).addClass("gm-range-start");
    } else {
        $("#gm-start-turn").val("");
    }

    if (eIdx !== null) {
        $("#gm-end-turn").val(eIdx);
        $(`#chat .mes[mesid="${eIdx}"]`).addClass("gm-range-end");
    } else {
        $("#gm-end-turn").val("");
    }

    if (sIdx !== null && eIdx !== null && sIdx <= eIdx) {
        for (let i = sIdx; i <= eIdx; i++) {
            $(`#chat .mes[mesid="${i}"]`).addClass("gm-in-range");
        }
        $("#gm-range-sum-btn").text(`🎯 ${sIdx}~${eIdx}턴 메인요약`);
        $("#gm-bookmark-text").text(`🎬 ${sIdx}~${eIdx}턴 메뉴`);
    } else {
        $("#gm-range-sum-btn").text(`🎯 구간 메인요약`);
        $("#gm-bookmark-text").text(`🎬 요약 메뉴`);
    }
}

export function clearRangeSelection() {
    runtime.selectedStartIdx = null;
    runtime.selectedEndIdx = null;
    updateRangeHighlight();
}

function buildTierSlotHtml(tier, idx, chunk, accentColor) {
    const hasContent = chunk && chunk.content && chunk.content.trim().length > 0;
    const rangeLabel = hasContent && chunk.range ? `(${escapeHtml(chunk.range)})` : "(비어 있음)";
    const contentVal = hasContent ? escapeHtml(chunk.content) : "";
    const clearTitle = tier === 1
        ? "이 조각을 비우고 해당 턴의 숨김을 해제합니다."
        : `이 Tier ${tier} 요약을 삭제합니다.`;
    const clearBtnHtml = hasContent
        ? `<span class="gm-clear-tier-btn" data-tier="${tier}" data-idx="${idx}" title="${clearTitle}">🗑️ 비우기</span>`
        : "";
    const titlePrefix = tier === 3 ? `아크 #${idx + 1}` : (tier === 2 ? `챕터 #${idx + 1}` : `조각 #${idx + 1}`);

    return `
        <div class="gm-fold-box gm-chunk-slot gm-tier-slot tier-${tier} gm-collapsed" data-tier="${tier}" data-idx="${idx}">
            <div class="gm-fold-header">
                <span class="gm-chunk-title-text" style="color:${hasContent ? accentColor : '#777'};">
                    ${titlePrefix} ${rangeLabel}
                </span>
                <div style="display:flex; align-items:center; gap:6px;">
                    ${clearBtnHtml}
                    <i class="fa-solid fa-chevron-down gm-fold-icon"></i>
                </div>
            </div>
            <div class="gm-fold-body">
                <textarea class="gm-textarea gm-tier-input" data-tier="${tier}" data-idx="${idx}" data-range="${hasContent ? escapeHtml(chunk.range || "") : ""}" placeholder="Tier ${tier} #${idx + 1} 요약 내용...">${contentVal}</textarea>
            </div>
        </div>
    `;
}

export function renderMacroTierSlots(gmData) {
    const limit = Math.max(2, Number(extension_settings[extensionName].consolidate_count) || 5);
    const tiers = gmData?.macro_tiers || { 1: [], 2: [], 3: [] };
    const t3 = tiers[3] || [];
    const t2 = tiers[2] || [];
    const t1 = tiers[1] || [];

    // 상단 및 각 티어별 카운터 갱신
    $("#gm-chunk-counter").text(`(T3:${t3.length} · T2:${t2.length}/${limit} · T1:${t1.length}/${limit})`);
    $("#gm-t3-count").text(`(${t3.length}개 누적)`);
    $("#gm-t2-count").text(`(${t2.length}/${limit})`);
    $("#gm-t1-count").text(`(${t1.length}/${limit})`);

    // Tier 3 (아크 연대기 - 누적)
    const c3 = $("#gm-tier3-container");
    if (c3.length > 0) {
        c3.empty();
        if (t3.length === 0) {
            c3.html(`<div class="gm-tier-empty">Tier 2가 ${limit}개 모이면 이곳에 최종 연대기로 누적됩니다.</div>`);
        } else {
            t3.forEach((chunk, i) => c3.append(buildTierSlotHtml(3, i, chunk, "#fcd34d")));
        }
    }

    // Tier 2 (챕터 요약 - 0~limit)
    const c2 = $("#gm-tier2-container");
    if (c2.length > 0) {
        c2.empty();
        if (t2.length === 0) {
            c2.html(`<div class="gm-tier-empty">Tier 1이 ${limit}개 모이면 이곳에 챕터 요약으로 승급됩니다.</div>`);
        } else {
            t2.forEach((chunk, i) => c2.append(buildTierSlotHtml(2, i, chunk, "#c4b5fd")));
        }
    }

    // Tier 1 (최근 조각 - 1~limit 고정 슬롯)
    const c1 = $("#gm-tier1-container");
    if (c1.length > 0) {
        c1.empty();
        const slotCount = Math.max(limit, t1.length);
        for (let i = 0; i < slotCount; i++) {
            c1.append(buildTierSlotHtml(1, i, t1[i], "#93c5fd"));
        }
    }
}

export function renderAllDividers(dividers = []) {
    $(".gm-summary-divider").remove();
    for (const info of dividers) {
        const targetMes = $(`#chat .mes[mesid="${info.mesId}"]`);
        if (targetMes.length > 0) {
            const dividerHtml = `
                <div class="gm-summary-divider" data-start="${info.startTurn}" data-end="${info.endTurn}" title="클릭하면 이 구간의 메시지 숨김(유령) 처리를 해제합니다.">
                    <span>⚡ GM: ${info.startTurn} ~ ${info.endTurn}턴 요약됨 (클릭 시 숨김 해제)</span>
                </div>`;
            targetMes.after(dividerHtml);
        }
    }
}

export function renderLorebookList(gmData) {
    const ongoingEl = $("#gm-ongoing-list");
    if (ongoingEl.length > 0) {
        ongoingEl.empty();
        const ongoing = gmData?.ongoing_events || [];
        if (ongoing.length === 0) {
            ongoingEl.html(`<div style="color:#777; font-size:0.76em; padding:4px 0;">현재 감지된 진행 중 사건이 없습니다.</div>`);
        } else {
            ongoing.forEach((ev, idx) => {
                ongoingEl.append(`
                    <div class="gm-ongoing-card" data-idx="${idx}">
                        <div class="gm-ongoing-info">
                            <span class="gm-pulse-dot"></span>
                            <span>[${escapeHtml(ev.title)}] (${ev.startTurn}턴~ 진행 중)</span>
                        </div>
                        <div class="gm-ongoing-actions">
                            <span class="gm-finish-event-btn" data-idx="${idx}" title="지금 턴을 끝으로 이 사건을 요약하여 완료 로어북으로 넘깁니다.">✅ 지금 완료</span>
                            <span class="gm-ongoing-del" data-idx="${idx}" style="cursor:pointer; color:#f87171; padding:0 4px;" title="진행 취소/삭제"><i class="fa-solid fa-xmark"></i></span>
                        </div>
                    </div>
                `);
            });
        }
    }

    const listEl = $("#gm-lore-list");
    if (listEl.length === 0) return;
    listEl.empty();

    const events = gmData?.micro_events || [];
    $("#gm-lore-count").text(`(${events.length})`);

    if (events.length === 0) {
        listEl.html(`<div style="text-align:center; color:#777; padding:15px 0; font-size:0.8em;">완료된 사건 로어북이 없습니다.</div>`);
        return;
    }

    events.forEach((ev, idx) => {
        const titleStr = ev.title ? `[${escapeHtml(ev.title)}]` : (ev.keys?.[0] ? `[${escapeHtml(ev.keys[0])}]` : "[사건 기록]");
        const keysStr = (ev.keys || []).join(", ");
        const isRecalled = ev._recalled ? "gm-recalled" : "";
        const scoreText = ev._lastScore !== undefined ? `${ev._lastScore}` : "완료";
        const badgeText = ev._recalled ? `🔥 호출됨 (${scoreText})` : `🟢 대기 (${scoreText})`;
        const collapsedClass = ev.content ? "gm-collapsed" : "";
        const startDisp = ev.startTurn !== undefined ? ev.startTurn : "?";
        const endDisp = ev.endTurn !== undefined ? ev.endTurn : "?";

        const isFirst = idx === 0;
        const isLast = idx === events.length - 1;

        const cardHtml = `
            <div class="gm-fold-box gm-lore-card ${isRecalled} ${collapsedClass}" data-idx="${idx}">
                <div class="gm-fold-header">
                    <span style="color:#93c5fd; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-right:4px;">
                        #${idx + 1} (${startDisp}~${endDisp}턴) <b style="color:#fcd34d;">${titleStr}</b>
                    </span>
                    <div style="display:flex; align-items:center; gap:3px; flex-shrink:0;">
                        <span class="gm-lore-badge">${badgeText}</span>
                        <span class="gm-lore-move-up" data-idx="${idx}" title="위로 이동" style="cursor:${isFirst ? 'default' : 'pointer'}; opacity:${isFirst ? '0.25' : '0.85'}; padding:2px 4px; font-size:0.85em;">▲</span>
                        <span class="gm-lore-move-down" data-idx="${idx}" title="아래로 이동" style="cursor:${isLast ? 'default' : 'pointer'}; opacity:${isLast ? '0.25' : '0.85'}; padding:2px 4px; font-size:0.85em;">▼</span>
                        <span class="gm-lore-del" data-idx="${idx}" title="이 사건 삭제"><i class="fa-solid fa-trash-can"></i></span>
                        <i class="fa-solid fa-chevron-down gm-fold-icon"></i>
                    </div>
                </div>
                <div class="gm-fold-body">
                    <input type="text" class="gm-lore-title gm-lore-keys" style="color:#93c5fd !important; margin-bottom:2px;" value="${escapeHtml(ev.title || "")}" placeholder="사건 제목 (예: 점심 식사)" />
                    <input type="text" class="gm-lore-keys gm-lore-keys-only" value="${escapeHtml(keysStr)}" placeholder="로어북 호출 키워드 (쉼표로 구분)" />
                    <textarea class="gm-lore-content gm-textarea" placeholder="상세 사건 기록...">${escapeHtml(ev.content || "")}</textarea>
                </div>
            </div>
        `;
        listEl.append(cardHtml);
    });
}

export async function updatePromptInjection(gmData) {
    await injectMemoryPrompt(gmData);
    if (gmData) renderLorebookList(gmData);
}

export async function refreshUIAndPrompt() {
    const gmData = getChatGMData();
    const s = extension_settings[extensionName];

    injectSceneButtons();

    if (!gmData) {
        $("#gm-state-tracker, #gm-open-tracker, #gm-items-tracker").val("");
        $("#gm-chunk-counter").text(`(T3:0 · T2:0/${s.consolidate_count} · T1:0/${s.consolidate_count})`);
        $("#gm-tier3-container, #gm-tier2-container, #gm-tier1-container, #gm-ongoing-list, #gm-lore-list").empty();
        $("#gm-lore-count").text("(0)");
        setExtensionPrompt(PROMPT_KEY, "", extension_prompt_types.BEFORE_PROMPT, 0);
        return;
    }

    const roomOn = isRoomEnabled();
    $("#gm_enabled").prop("checked", roomOn);
    $("#gm-room-toggle-btn")
        .removeClass("gm-room-on gm-room-off")
        .addClass(roomOn ? "gm-room-on" : "gm-room-off")
        .html(roomOn ? "<span>🟢 ON</span>" : "<span>⚪ OFF</span>");

    $("#gm-state-tracker").val(gmData.state);
    $("#gm-open-tracker").val(gmData.open);
    $("#gm-items-tracker").val(gmData.items);

    renderMacroTierSlots(gmData);
    renderAllDividers(gmData.dividers);
    await updatePromptInjection(gmData);
}

export async function autoSaveIfDirty(showToast = true) {
    if (!runtime.isStateDirty && !runtime.isLoreDirty) return;
    const gmData = getChatGMData();
    if (!gmData) return;

    if (runtime.isStateDirty) {
        const oldT1Ranges = (gmData.macro_tiers[1] || []).map(c => c.range).filter(Boolean);
        const newTiers = { 1: [], 2: [], 3: [] };

        $(".gm-tier-input").each(function () {
            const tier = Number($(this).attr("data-tier"));
            const val = $(this).val().trim();
            const range = $(this).attr("data-range") || "수동 입력";
            if (val.length > 0 && newTiers[tier]) {
                newTiers[tier].push({ range, content: val });
            }
        });

        // Tier 1 조각을 직접 지웠을 경우 해당 턴의 숨김 해제
        const remainingT1Ranges = new Set(newTiers[1].map(c => c.range));
        for (const oldR of oldT1Ranges) {
            if (!remainingT1Ranges.has(oldR)) {
                unhideRangeAndDivider(gmData, oldR);
            }
        }

        gmData.macro_tiers = newTiers;
        gmData.state = $("#gm-state-tracker").val();
        gmData.open = $("#gm-open-tracker").val();
        gmData.items = $("#gm-items-tracker").val();
        runtime.isStateDirty = false;
        $("#gm-rollback-state-btn").removeClass("gm-has-unsaved");

        renderMacroTierSlots(gmData);
        renderAllDividers(gmData.dividers);
    }

    if (runtime.isLoreDirty) {
        const cards = $(".gm-lore-card");
        for (let i = 0; i < cards.length; i++) {
            const card = $(cards[i]);
            const idx = Number(card.attr("data-idx"));
            if (!gmData.micro_events[idx]) continue;

            const titleStr = card.find(".gm-lore-title").val() || "";
            const keysStr = card.find(".gm-lore-keys-only").val() || "";
            const contentStr = card.find(".gm-lore-content").val() || "";

            gmData.micro_events[idx].title = titleStr.trim();
            gmData.micro_events[idx].keys = keysStr.split(",").map(k => k.trim()).filter(Boolean);
            gmData.micro_events[idx].content = contentStr.trim();
            gmData.micro_events[idx].vector = await computeVector(`${titleStr} ${keysStr} ${contentStr}`);
        }
        runtime.isLoreDirty = false;
        $("#gm-rollback-lore-btn").removeClass("gm-has-unsaved");
    }

    await saveChatConditional();
    await updatePromptInjection(gmData);
    if (showToast) {
        toastr.success("수정한 기억이 자동 저장되었습니다.", "🧠 Genius Memory", { timeOut: 1500 });
    }
}