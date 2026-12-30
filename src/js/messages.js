// ResQNet — Emergency Messages & Offline BLE Chat Controller
import { escapeHtml, formatTime, generateId, statusLabel, getHashParams, getUserFriendlyError } from './utils.js';
import {
  subscribeEmergencies,
  subscribeEmergencyMessages,
  createEmergencyMessage,
  acknowledgeMessage,
} from './firebase-service.js';
import { getOfflineEmergencies, getOfflineMessages, saveOfflineMessage } from './offline-storage.js';
import { createBlePacket, enqueueRelayPacket } from './ble-message-queue.js';
import { registerBleIncomingHandler, getBleCapabilities } from './ble-service.js';
import { syncPendingOfflineRecords } from './sos.js';
import { isOnline } from './network-status.js';
import { validateMessageInput } from './validation.js';
import { showToast } from './notifications.js';

export function renderMessagesView(container, { profile }) {
  const params = getHashParams();
  let selectedEmergencyId = params.get('id') || '';
  const initialTarget = params.get('target') || '';
  let recipientTarget = ['rescuer', 'victim', 'all'].includes(initialTarget)
    ? initialTarget
    : profile.role === 'victim'
      ? 'rescuer'
      : profile.role === 'volunteer'
        ? 'rescuer'
        : 'victim';
  let threads = [];
  let unsubThreads = null;
  let unsubMsgs = null;

  container.innerHTML = `
    <div class="page-heading">
      <div>
        <h1>Emergency Messages</h1>
        <p>Exchange real-time updates when online, or save messages to send automatically when you reconnect.</p>
      </div>
    </div>

    <div class="messages-layout">
      <aside class="card thread-list-card">
        <h3 class="card-title" style="padding:0 6px;">Emergency Threads</h3>
        <div class="thread-list" id="msg-threads">
          <div class="loading-state"><span class="spinner"></span><span>Loading conversations...</span></div>
        </div>
      </aside>

      <section class="card chat-card">
        <div class="chat-header">
          <div>
            <h3 id="chat-title">Select an Emergency Thread</h3>
            <p id="chat-subtitle">Choose an emergency on the left to view or send messages.</p>
          </div>
          <span class="status-label ${isOnline() ? 'status-online' : 'status-offline'}" style="color:#fff;">
            ${isOnline() ? 'Connected' : 'Offline'}
          </span>
        </div>
        <div class="chat-banner" id="chat-banner">
          <span>${
            isOnline()
              ? "You're connected — messages are delivered right away."
              : 'You are offline — messages are saved and will send automatically when you reconnect.'
          }</span>
          ${
            isOnline()
              ? `<button type="button" class="btn btn-outline btn-sm" id="btn-sync-messages" style="min-height:28px;padding:2px 10px;">Send Saved Messages</button>`
              : ''
          }
        </div>
        <div class="chat-messages" id="chat-messages">
          <div class="empty-state">
            <h4>No thread selected</h4>
            <p>Select an emergency alert to start communicating.</p>
          </div>
        </div>
        <form class="chat-composer" id="chat-form">
          ${
            profile.role === 'victim'
              ? ''
              : `<select id="chat-recipient" class="form-select" style="width:auto;min-height:42px;padding:6px 10px;" aria-label="Message recipient">
                  <option value="rescuer" ${recipientTarget === 'rescuer' ? 'selected' : ''}>To: Assigned Rescuer</option>
                  <option value="all" ${recipientTarget === 'all' ? 'selected' : ''}>Relay: All Responders</option>
                  <option value="victim" ${recipientTarget === 'victim' ? 'selected' : ''}>To: Victim</option>
                </select>`
          }
          <input type="text" id="chat-input" class="form-input" maxlength="1000" placeholder="Type an emergency message..." disabled />
          <button type="submit" class="btn btn-primary btn-sm" id="chat-send-btn" disabled>Send</button>
        </form>
      </section>
    </div>
  `;

  const recipientSelect = container.querySelector('#chat-recipient');
  if (recipientSelect) {
    recipientSelect.addEventListener('change', (e) => {
      recipientTarget = e.target.value;
    });
  }

  function renderThreads() {
    const el = container.querySelector('#msg-threads');
    if (!threads.length) {
      const emptyMsg =
        profile.role === 'volunteer'
          ? 'No emergency threads yet. Incoming victim requests will appear here automatically for coordination and relay.'
          : 'No emergency threads yet. Send an SOS from the Victim Dashboard to begin.';
      el.innerHTML = `<div class="empty-state" style="padding:20px 10px;"><p>${emptyMsg}</p></div>`;
      return;
    }

    if (!selectedEmergencyId || !threads.some((t) => t.emergencyId === selectedEmergencyId)) {
      selectedEmergencyId = threads[0].emergencyId;
      subscribeSelectedThread();
    }

    el.innerHTML = threads
      .map(
        (t) => `
      <button type="button" class="thread-item ${t.emergencyId === selectedEmergencyId ? 'is-active' : ''}" data-thread="${escapeHtml(t.emergencyId)}">
        <span class="thread-item-title">${escapeHtml(t.emergencyType)} SOS — ${escapeHtml(t.victimName)}</span>
        <span class="thread-item-meta">${escapeHtml(statusLabel(t.status))} · <span class="mono">${escapeHtml(t.emergencyId.slice(0, 14))}</span></span>
      </button>`
      )
      .join('');

    el.querySelectorAll('[data-thread]').forEach((btn) =>
      btn.addEventListener('click', () => {
        selectedEmergencyId = btn.dataset.thread;
        renderThreads();
        subscribeSelectedThread();
      })
    );
  }

  function renderMessages(msgs) {
    const box = container.querySelector('#chat-messages');
    if (!msgs.length) {
      box.innerHTML = `<div class="empty-state"><h4>No messages yet</h4><p>Send a message below to coordinate rescue efforts.</p></div>`;
      return;
    }

    box.innerHTML = msgs
      .map((m) => {
        const senderId = m.senderId || m.sender_id;
        const isMine = senderId === profile.uid;
        const ack = m.acknowledgementStatus || m.acknowledgement_status || 'delivered';
        const hops = m.hopCount ?? m.hop_count ?? 0;
        const transport = m.transport === 'ble_relay' || hops > 0 ? 'Relayed' : m.syncStatus === 'pending' ? 'Saved Offline' : 'Sent Online';
        return `
          <div class="msg-bubble ${isMine ? 'msg-bubble--mine' : ''}">
            <div class="msg-sender">${escapeHtml(m.senderName || m.sender_name || 'User')} · ${escapeHtml(m.senderRole || m.sender_role || 'user')}</div>
            <div class="msg-text">${escapeHtml(m.payload)}</div>
            <div class="msg-meta">
              <span>${escapeHtml(formatTime(m.createdAt || m.timestamp || m.savedAt))}</span>
              <span>·</span>
              <span>${escapeHtml(statusLabel(ack))}</span>
              <span>·</span>
              <span>${escapeHtml(transport)}</span>
              ${hops > 0 ? `<span>· ${escapeHtml(hops)} hops</span>` : ''}
              ${
                !isMine && ack !== 'acknowledged' && isOnline() && m.syncStatus !== 'pending'
                  ? `<button type="button" class="btn btn-ghost btn-sm" style="min-height:22px;padding:0 6px;font-size:0.72rem;" data-ack="${escapeHtml(m.messageId || m.message_id)}">Ack</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    box.querySelectorAll('[data-ack]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        try {
          await acknowledgeMessage(selectedEmergencyId, btn.dataset.ack);
          showToast('Acknowledgement sent.', 'success');
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't confirm this message. Please try again."), 'error');
        }
      })
    );
    box.scrollTop = box.scrollHeight;
  }

  async function subscribeSelectedThread() {
    if (unsubMsgs) {
      unsubMsgs();
      unsubMsgs = null;
    }

    const thread = threads.find((t) => t.emergencyId === selectedEmergencyId);
    const input = container.querySelector('#chat-input');
    const sendBtn = container.querySelector('#chat-send-btn');

    if (!thread) {
      input.disabled = true;
      sendBtn.disabled = true;
      return;
    }

    container.querySelector('#chat-title').textContent = `${thread.emergencyType} SOS — ${thread.victimName}`;
    container.querySelector('#chat-subtitle').textContent = `${thread.emergencyId} · ${statusLabel(thread.status)}`;
    input.disabled = false;
    sendBtn.disabled = false;

    const mergeAndShow = async (remoteMsgs) => {
      const localMsgs = await getOfflineMessages(selectedEmergencyId);
      const map = new Map();
      for (const rm of remoteMsgs) map.set(rm.messageId, { ...rm, syncStatus: 'synced' });
      for (const lm of localMsgs) {
        const id = lm.messageId || lm.message_id;
        if (!map.has(id)) map.set(id, lm);
      }
      const merged = Array.from(map.values()).sort(
        (a, b) =>
          (a.createdAt?.seconds * 1000 || a.timestamp || a.savedAt || 0) -
          (b.createdAt?.seconds * 1000 || b.timestamp || b.savedAt || 0)
      );
      renderMessages(merged);
    };

    if (isOnline() && thread.syncStatus !== 'pending') {
      unsubMsgs = subscribeEmergencyMessages(
        selectedEmergencyId,
        (items) => mergeAndShow(items),
        () => mergeAndShow([])
      );
    } else {
      mergeAndShow([]);
    }
  }

  async function mergeThreads(remoteThreads) {
    const offline = await getOfflineEmergencies();
    const map = new Map();
    for (const t of remoteThreads) map.set(t.emergencyId, { ...t, syncStatus: 'synced' });
    for (const o of offline) {
      if (
        (o.victimUid === profile.uid ||
          profile.role === 'admin' ||
          profile.role === 'volunteer' ||
          (profile.role === 'rescuer' && profile.approvalStatus === 'approved' && profile.active !== false)) &&
        !map.has(o.emergencyId)
      ) {
        map.set(o.emergencyId, o);
      }
    }
    threads = Array.from(map.values());
    renderThreads();
  }

  container.querySelector('#chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!selectedEmergencyId) return;
    const input = container.querySelector('#chat-input');
    const check = validateMessageInput(input.value);
    if (!check.valid) {
      showToast(check.error, 'warning');
      return;
    }

    const thread = threads.find((t) => t.emergencyId === selectedEmergencyId);
    const threadLat = Number(thread?.latitude || 0);
    const threadLng = Number(thread?.longitude || 0);
    const threadLocStatus =
      thread?.locationStatus || (threadLat === 0 && threadLng === 0 ? 'unavailable' : 'available');
    const packet = await createBlePacket({
      messageId: generateId('msg'),
      emergencyId: selectedEmergencyId,
      senderId: profile.uid,
      senderName: profile.fullName || 'ResQNet User',
      senderRole: profile.role || 'victim',
      recipientRole: profile.role === 'victim' ? 'rescuer' : recipientTarget,
      messageType: recipientTarget === 'all' && profile.role === 'volunteer' ? 'relay' : 'text',
      payload: check.value,
      latitude: threadLat,
      longitude: threadLng,
      locationStatus: threadLocStatus,
    });

    input.value = '';
    await saveOfflineMessage({
      ...packet,
      messageId: packet.message_id,
      emergencyId: packet.emergency_id,
      senderId: packet.sender_id,
      senderName: packet.sender_name,
      senderRole: packet.sender_role,
      recipientRole: packet.recipient_role,
      messageType: packet.message_type,
      acknowledgementStatus: isOnline() ? 'delivered' : 'queued',
      syncStatus: isOnline() && thread?.syncStatus !== 'pending' ? 'synced' : 'pending',
    });

    if (isOnline() && thread?.syncStatus !== 'pending') {
      try {
        await createEmergencyMessage({
          messageId: packet.message_id,
          emergencyId: selectedEmergencyId,
          senderId: profile.uid,
          senderName: profile.fullName || 'ResQNet User',
          senderRole: profile.role || 'victim',
          recipientRole: packet.recipient_role,
          messageType: packet.message_type,
          payload: check.value,
          latitude: packet.latitude,
          longitude: packet.longitude,
          locationStatus: threadLocStatus,
          hopCount: 0,
          maximumHops: 5,
          acknowledgementStatus: 'delivered',
          integrityHash: packet.integrity_hash,
          expiryTimestamp: packet.expiry_timestamp,
        });
      } catch (err) {
        await enqueueRelayPacket(packet);
        showToast('Your emergency message is saved and waiting to be sent.', 'warning');
      }
    } else {
      await enqueueRelayPacket(packet);
      showToast('Your emergency message is saved and waiting to be sent.', 'info');
      subscribeSelectedThread();
    }
  });

  const syncBtn = container.querySelector('#btn-sync-messages');
  if (syncBtn) {
    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      const res = await syncPendingOfflineRecords(profile);
      syncBtn.disabled = false;
      showToast(
        res.syncedMessages > 0
          ? `Sent ${res.syncedMessages} saved message(s).`
          : 'All messages are up to date.',
        res.syncedMessages > 0 ? 'success' : 'info'
      );
      if (selectedEmergencyId) subscribeSelectedThread();
    });
  }

  const unsubBle = registerBleIncomingHandler((storedMsg) => {
    if (storedMsg.emergencyId === selectedEmergencyId) {
      subscribeSelectedThread();
    }
    showToast(`New relayed message from ${storedMsg.senderName || 'a nearby device'}.`, 'info');
  });

  if (isOnline()) {
    unsubThreads = subscribeEmergencies(
      profile,
      (items) => mergeThreads(items),
      () => mergeThreads([])
    );
  } else {
    mergeThreads([]);
  }

  return () => {
    if (unsubThreads) unsubThreads();
    if (unsubMsgs) unsubMsgs();
    if (unsubBle) unsubBle();
  };
}
