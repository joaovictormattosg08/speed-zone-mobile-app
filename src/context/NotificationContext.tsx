import { createContext, PropsWithChildren, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { router } from 'expo-router';
import { getPushToken, Notifications } from '../utils/pushNotifications';
import { useAuth } from './AuthContext';
import { useStore } from './StoreContext';

export type CustomerNotification = { id: string; title: string; target: string; createdAt: string; read: boolean };
type NotificationState = { items: CustomerNotification[]; loading: boolean; error: string; pushStatus: string; testPush: () => Promise<void>; refresh: () => Promise<void>; markRead: (id: string) => Promise<void> };
const Context = createContext<NotificationState | null>(null);
export function NotificationProvider({ children }: PropsWithChildren) {
  const { user, syncNotifications, readNotification, registerPush, testPush: sendTestPush } = useAuth();
  const { favorites } = useStore();
  const [items, setItems] = useState<CustomerNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pushStatus, setPushStatus] = useState('');
  const testPush = async () => {
    const pushToken = await getPushToken();
    if (!pushToken) throw new Error('Notificações desativadas ou aparelho incompatível. Libere a permissão e use o APK no celular.');
    try { await registerPush(pushToken); }
    catch (cause) {
      if ((cause as { status?: number }).status === 404) throw new Error('A API em execução está desatualizada. Reinicie npm run api na pasta speed-zone 2/speed-zone-mobile-app.');
      throw cause;
    }
    setPushStatus('Notificações push ativadas neste aparelho.');
    await sendTestPush();
  };
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    const current = ++generation.current;
    try {
      const next = await syncNotifications(favorites);
      if (generation.current === current) { setItems(next); setError(''); }
    } catch (cause) { if (generation.current === current) setError((cause as Error).message); }
    finally { if (generation.current === current) setLoading(false); }
  }, [user, favorites, syncNotifications]);
  useEffect(() => {
    const version = generation;
    // The request updates state after the API response.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, 15000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { version.current++; clearInterval(timer); listener.remove(); };
  }, [refresh]);
  useEffect(() => {
    if (!user) return;
    let active = true;
    const register = async () => {
      try {
        const pushToken = await getPushToken();
        if (active && pushToken) { await registerPush(pushToken); setPushStatus('Notificações push ativadas neste aparelho.'); }
        else if (active) setPushStatus('Permita notificações nas configurações do celular para receber avisos.');
      } catch (cause) { if (active) setPushStatus(`Não foi possível ativar o push: ${(cause as Error).message}`); }
    };
    void register();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void register(); });
    return () => { active = false; subscription.remove(); };
  }, [user, registerPush]);
  useEffect(() => {
    if (!user) return;
    const open = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.content.data?.orderId;
      if (typeof id === 'string' && /^SZ-[A-F0-9]{8}$/.test(id)) router.push(`/order/${id}`);
    };
    const last = Notifications.getLastNotificationResponse();
    if (last) { open(last); void Notifications.clearLastNotificationResponseAsync(); }
    const tap = Notifications.addNotificationResponseReceivedListener(open);
    const received = Notifications.addNotificationReceivedListener(() => { void refresh(); });
    return () => { tap.remove(); received.remove(); };
  }, [user, refresh]);
  const markRead = async (id: string) => {
    try {
      await readNotification(id);
      generation.current++;
      setItems(previous => previous.map(item => id === 'all' || item.id === id ? { ...item, read: true } : item));
      setError('');
    } catch (cause) { setError((cause as Error).message); throw cause; }
  };
  return <Context.Provider value={{ items, loading, error, pushStatus, testPush, refresh, markRead }}>{children}</Context.Provider>;
}
export function useNotifications() {
  const value = useContext(Context);
  if (!value) throw new Error('NotificationProvider is required');
  return value;
}
