import { notificationDevice } from '../utils/notificationDevice';
import type { CustomerNotification } from './NotificationContext';
import Constants from 'expo-constants';
import { CouponBenefit, Promotion, PromotionDraft } from '../data/coupons';
import { ManagedUser, UserDraft, UserLog } from '../data/users';
import { InventoryProduct } from '../data/inventory';
import { AdminOrder, AdminOverview } from '../data/admin';
import { Loyalty, LoyaltyCoupon } from '../data/loyalty';
import { DeliveryAddress } from '../utils/address';
import { SupportTicket, TicketDraft } from '../data/support';
import { ShippingChoice } from '../utils/cartPricing';
import { CheckoutDetails, Order, OrderStatus } from '../data/orders';
import { createContext, PropsWithChildren, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

export type PilotCar = { id: string; model: string; engine: string; year: string; color: string; power: string; exhaust: string };
type PushAuth = { registerPush: (pushToken: string) => Promise<void>; testPush: () => Promise<void>; unregisterPush: () => Promise<void> };
export type Pilot = { canSupport?: boolean; isAdmin?: boolean; deliveryAddress?: DeliveryAddress; id: string; name: string; surname: string; email: string; phone: string; photo: string | null; cars: PilotCar[]; activeCarId: string | null; address: string };
type Credentials = { email: string; password: string; remember: boolean; name?: string; surname?: string };
type CouponDashboard = { coupons: Promotion[]; metrics: { savings:number; used:number; average:number; growth:number|null } };
type Auth = { syncNotifications: (favorites: string[]) => Promise<CustomerNotification[]>; readNotification: (id: string) => Promise<void>; couponDashboard: () => Promise<CouponDashboard>; listCoupons: () => Promise<CouponBenefit[]>; listAdminCoupons: () => Promise<Promotion[]>; saveCoupon: (code: string | null, body: PromotionDraft) => Promise<Promotion>; listUsers: () => Promise<ManagedUser[]>; saveUser: (id: string | null, body: UserDraft) => Promise<ManagedUser>; userLogs: (id: string) => Promise<UserLog[]>; listAdminTickets: () => Promise<SupportTicket[]>; getAdminTicket: (id: string) => Promise<SupportTicket>; respondTicket: (id: string, values: { text: string; status: 'open' | 'closed'; requestKey: string; expectedUpdatedAt: string }) => Promise<SupportTicket>; productRequest: (path: string, method?: string, body?: unknown) => Promise<{ products: InventoryProduct[]; product: InventoryProduct }>; listAdminOrders: () => Promise<AdminOrder[]>; changeOrderStatus: (id: string, status: OrderStatus, expectedStatus: OrderStatus) => Promise<Order>; getAdminOverview: () => Promise<AdminOverview>; getLoyalty: () => Promise<Loyalty>; redeemReward: (rewardId: string, requestKey: string) => Promise<LoyaltyCoupon>; listTickets: () => Promise<SupportTicket[]>; getTicket: (id: string) => Promise<SupportTicket>; createTicket: (draft: TicketDraft, requestKey: string) => Promise<SupportTicket>; updateTicket: (id: string, values: { text?: string; requestKey?: string; status?: 'open' | 'closed' }) => Promise<SupportTicket>; listOrders: () => Promise<Order[]>; placeOrder: (items: { id: string; quantity: number }[], coupon: string | null, requestKey: string, delivery: ShippingChoice, checkout?: CheckoutDetails) => Promise<Order>; user: Pilot | null; loading: boolean; startupError: string; retry: () => Promise<void>; authenticate: (mode: 'login' | 'register', values: Credentials) => Promise<void>; update: (values: Partial<Omit<Pilot, 'id'>>) => Promise<void>; logout: () => Promise<void> };
const Context = createContext<(Auth & PushAuth) | null>(null);
const key = 'speedzone.session';
const developmentHost = __DEV__ && Platform.OS !== 'web' && Constants.expoConfig?.hostUri;
const api = (Platform.OS === 'android' ? process.env.EXPO_PUBLIC_ANDROID_API_URL : undefined)
  || (Platform.OS !== 'web' ? process.env.EXPO_PUBLIC_NATIVE_API_URL : undefined)
  || process.env.EXPO_PUBLIC_API_URL
  || (developmentHost && `http://${new URL('http://' + developmentHost).hostname}:3001`)
  || (Platform.OS === 'web' && typeof window !== 'undefined' ? `http://${window.location.hostname}:3001` : 'http://127.0.0.1:3001');
const tunnelHeaders: Record<string, string> = api.includes('ngrok-free.') ? { 'ngrok-skip-browser-warning': 'speedzone-app' } : {};
export function AuthProvider({ children }: PropsWithChildren) {
  const [user, setUser] = useState<Pilot | null>(null);
  const [loading, setLoading] = useState(true);
  const [startupError, setStartupError] = useState('');
  const token = useRef<string | null>(null);
  const request = useCallback(async (path: string, method = 'GET', body?: unknown, timeoutMs = 15000) => {
    let response: Response;
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { response = await fetch(`${api}${path}`, { method, credentials: 'include', signal: controller.signal, headers: { ...tunnelHeaders, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token.current ? { Authorization: `Bearer ${token.current}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); }
    catch { throw new Error(`Não foi possível conectar à API em ${api}. Confira se a API está rodando e se este endereço é acessível no dispositivo.`); }
    finally { clearTimeout(timer); }
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 401 && !path.startsWith('/auth/')) { setUser(null); token.current = null; if (Platform.OS !== 'web') await SecureStore.deleteItemAsync(key); }
      throw Object.assign(new Error(data.error || 'Não foi possível concluir.'), { status: response.status });
    }
    return data;
  }, []);
  const syncNotifications = useCallback(async (favorites: string[]): Promise<CustomerNotification[]> => (await request('/notifications/sync', 'POST', { favorites, deviceId: await notificationDevice() })).notifications, [request]);
  const registerPush = useCallback(async (pushToken: string) => { await request('/notifications/push/register', 'POST', { pushToken, deviceId: await notificationDevice() }); }, [request]);
  const testPush = useCallback(async () => { await request('/notifications/push/test', 'POST', { deviceId: await notificationDevice() }); }, [request]);
  const unregisterPush = useCallback(async () => { await request('/notifications/push/unregister', 'POST', { deviceId: await notificationDevice() }); }, [request]);
  const readNotification = useCallback(async (id: string): Promise<void> => { await request('/notifications/read', 'POST', { id }); }, [request]);
  const restore = useCallback(async () => {
    try {
      if (Platform.OS !== 'web') {
        token.current = await SecureStore.getItemAsync(key);
        // Without a saved native session, login does not need a network round trip.
        if (!token.current) return;
      }
      const data = await request('/me', 'GET', undefined, 8000);
      setUser(data.user);
    }
    catch (error) { if ((error as { status?: number }).status !== 401) setStartupError('Confira sua conexão com a internet e tente novamente. Seus itens salvos continuam neste aparelho.'); }
    finally { setLoading(false); }
  }, [request]);
  // State is updated only after the asynchronous session request resolves.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void restore(); }, [restore]);
  const retry = async () => { setLoading(true); setStartupError(''); await restore(); };
  const authenticate: Auth['authenticate'] = async (mode, values) => {
    const data = await request(`/auth/${mode}`, 'POST', values);
    if (Platform.OS !== 'web') { token.current = data.token; if (values.remember) await SecureStore.setItemAsync(key, data.token); else await SecureStore.deleteItemAsync(key); }
    setUser(data.user);
  };
  const update: Auth['update'] = async values => {
    const data = await request('/me', 'PATCH', values);
    if (values.deliveryAddress) {
      const saved = data.user?.deliveryAddress;
      const confirmed = saved && Object.entries(values.deliveryAddress).every(([key, value]) => saved[key] === value.trim());
      if (!confirmed) throw new Error('O servidor não confirmou o endereço. Reinicie a API com Ctrl+C e npm run api, depois toque em Salvar novamente. Seus campos continuam preenchidos.');
    }
    setUser(data.user);
  };
  const listCoupons = useCallback(async (): Promise<CouponBenefit[]> => (await request('/coupons')).coupons, [request]);
  const couponDashboard = useCallback((): Promise<CouponDashboard> => request('/admin/coupons'), [request]);
  const listAdminCoupons = useCallback(async (): Promise<Promotion[]> => (await request('/admin/coupons')).coupons, [request]);
  const saveCoupon = async (code: string | null, body: PromotionDraft): Promise<Promotion> => (await request(code ? '/admin/coupons/'+code : '/admin/coupons', code ? 'PATCH' : 'POST', body)).coupon;
  const listUsers = useCallback(async (): Promise<ManagedUser[]> => (await request('/admin/users')).users, [request]);
  const saveUser = async (id: string | null, body: UserDraft): Promise<ManagedUser> => (await request(id ? '/admin/users/'+id : '/admin/users', id ? 'PATCH' : 'POST', body)).user;
  const userLogs = useCallback(async (id: string): Promise<UserLog[]> => (await request('/admin/users/'+id+'/logs')).logs, [request]);
  const listAdminTickets = useCallback(async (): Promise<SupportTicket[]> => (await request('/admin/support')).tickets, [request]);
  const getAdminTicket = useCallback(async (id: string): Promise<SupportTicket> => (await request('/admin/support/' + encodeURIComponent(id))).ticket, [request]);
  const respondTicket: Auth['respondTicket'] = async (id, values) => (await request('/admin/support/' + encodeURIComponent(id), 'PATCH', values)).ticket;
  const getLoyalty = useCallback(async (): Promise<Loyalty> => request('/loyalty'), [request]);
  const redeemReward = async (rewardId: string, requestKey: string): Promise<LoyaltyCoupon> => (await request('/loyalty/redeem', 'POST', { rewardId, requestKey })).coupon;
  const listAdminOrders = useCallback(async (): Promise<AdminOrder[]> => (await request('/admin/orders')).orders, [request]);
  const changeOrderStatus = async (id: string, status: OrderStatus, expectedStatus: OrderStatus): Promise<Order> => (await request('/admin/orders/' + encodeURIComponent(id), 'PATCH', { status, expectedStatus })).order;
  const getAdminOverview = useCallback(async (): Promise<AdminOverview> => request('/admin/overview'), [request]);
  const listOrders = useCallback(async (): Promise<Order[]> => (await request('/orders')).orders, [request]);
  const placeOrder = async (items: { id: string; quantity: number }[], coupon: string | null, requestKey: string, delivery: ShippingChoice, checkout?: CheckoutDetails): Promise<Order> => (await request('/orders', 'POST', { items, coupon, requestKey, delivery, checkout })).order;
  const listTickets = useCallback(async (): Promise<SupportTicket[]> => (await request('/support/tickets')).tickets, [request]);
  const getTicket = useCallback(async (id: string): Promise<SupportTicket> => (await request('/support/tickets/' + encodeURIComponent(id))).ticket, [request]);
  const createTicket = async (draft: TicketDraft, requestKey: string): Promise<SupportTicket> => (await request('/support/tickets', 'POST', { ...draft, requestKey })).ticket;
  const updateTicket = async (id: string, values: { text?: string; requestKey?: string; status?: 'open' | 'closed' }): Promise<SupportTicket> => (await request('/support/tickets/' + encodeURIComponent(id), 'PATCH', values)).ticket;
  const logout = async () => { try { await unregisterPush(); } catch {} await request('/auth/logout', 'POST', {}); if (Platform.OS !== 'web') await SecureStore.deleteItemAsync(key); token.current = null; setUser(null); };
  return <Context.Provider value={{ registerPush, testPush, unregisterPush, syncNotifications, readNotification, couponDashboard, listCoupons, listAdminCoupons, saveCoupon, listUsers, saveUser, userLogs, listAdminTickets, getAdminTicket, respondTicket, productRequest: request, listAdminOrders, changeOrderStatus, getAdminOverview, getLoyalty, redeemReward, listTickets, getTicket, createTicket, updateTicket, listOrders, placeOrder, user, loading, startupError, retry, authenticate, update, logout }}>{children}</Context.Provider>;
}
export function useAuth() { const context = useContext(Context); if (!context) throw new Error('AuthProvider is required'); return context; }
