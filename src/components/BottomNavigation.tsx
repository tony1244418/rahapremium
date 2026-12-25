'use client';

import React, { useState, useEffect } from 'react';
import { Compass, AlertTriangle, Radio } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { usePlatformControls } from '@/contexts/PlatformControlContext';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export default function BottomNavigation() {
  const { t } = useLanguage();
  const { user, adminUser, loading: authLoading } = useAuth();
  const { toggles, loading: togglesLoading } = usePlatformControls();
  const pathname = usePathname();
  const [isClient, setIsClient] = useState(false);

  useEffect(() => {
    setIsClient(true);
  }, []);

  // Show the +18 icon only when the section is enabled by an admin.
  // When turned off it is hidden for everyone (admins manage adult content
  // from the admin panel, not the public +18 tab).
  const liveTvEnabled = togglesLoading ? true : (toggles.liveTvEnabled ?? true);
  const adultSectionEnabled = togglesLoading ? true : toggles.adultSectionEnabled;
  const shouldShowAdultIcon = !authLoading && isClient && adultSectionEnabled;

  // External Live TV URL (overridable via NEXT_PUBLIC_LIVE_TV_URL).
  const rawLiveTvUrl = (process.env.NEXT_PUBLIC_LIVE_TV_URL || 'http://live.rahapremium.com/').trim();
  const liveTvUrl = rawLiveTvUrl
    ? rawLiveTvUrl.startsWith('http://') || rawLiveTvUrl.startsWith('https://')
      ? rawLiveTvUrl
      : `https://${rawLiveTvUrl}`
    : '';

  // External 18+ URL (overridable via NEXT_PUBLIC_ADULT_URL).
  const rawAdultUrl = (process.env.NEXT_PUBLIC_ADULT_URL || 'https://www.moviezetu.online/').trim();
  const adultUrl = rawAdultUrl
    ? rawAdultUrl.startsWith('http://') || rawAdultUrl.startsWith('https://')
      ? rawAdultUrl
      : `https://${rawAdultUrl}`
    : '';
  const isAdultExternal = Boolean(adultUrl);

  const navItems = [
    { icon: Compass, label: t('home'), href: '/' },
    ...(liveTvEnabled
      ? [{ icon: Radio, label: 'Live TV', href: liveTvUrl, isLiveTV: true, isExternal: true }]
      : []),
    ...(shouldShowAdultIcon
      ? [{
          icon: AlertTriangle,
          label: t('adultContentShort'),
          href: isAdultExternal ? adultUrl : '/adult',
          requireAuth: false,
          adultOnly: true,
          warning: true,
          isExternal: isAdultExternal,
        }]
      : []),
  ];

  const isPaymentModalOpen = typeof document !== 'undefined' && document.body.classList.contains('payment-modal-open');

  if (isPaymentModalOpen) return null;

  return (
    <nav
        className="mobile-nav"
        style={{
          background: 'rgba(30, 107, 239, 0.98)',
          backdropFilter: 'blur(24px)',
          WebkitBackdropFilter: 'blur(24px)',
          borderTop: '1px solid rgba(255,255,255,0.15)',
        }}
      >
        <div className="flex items-stretch">
        {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = pathname === item.href;
            const shouldRedirectToAuth = item.requireAuth && !user && !adminUser;
            // Use item-level isExternal flag, and also detect http/https hrefs
            const isExternal = item.isExternal || item.href.startsWith('http://') || item.href.startsWith('https://');
            const targetHref = shouldRedirectToAuth ? `/auth?redirect=${encodeURIComponent(item.href)}` : item.href;

            const innerContent = (
              <>
                {/* Active top pill */}
                {isActive && (
                  <span
                    className="absolute top-1.5 left-1/2 -translate-x-1/2 h-1 rounded-full transition-all duration-300"
                    style={{
                      width: '32px',
                      background: '#ffffff',
                      boxShadow: '0 0 10px #ffffff80',
                    }}
                  />
                )}

                {/* Icon */}
                <div className="relative flex items-center justify-center mb-0.5">
                  <Icon
                    size={22}
                    className={`mb-0.5 transition-all duration-200 ${
                      isActive
                        ? 'text-white drop-shadow-[0_0_8px_rgba(255,255,255,0.8)]'
                        : 'text-white/60 group-hover:text-white'
                    }`}
                    style={item.isLiveTV && isActive ? { animation: 'pulse 1.5s infinite' } : {}}
                  />
                  {/* Live dot */}
                  {item.isLiveTV && (
                    <span className="absolute -top-0.5 -right-1 w-2 h-2 bg-white rounded-full">
                      <span className="absolute inset-0 rounded-full bg-white animate-ping opacity-75" />
                    </span>
                  )}
                </div>

                {/* Label */}
                <span
                  className={`text-xs font-semibold transition-colors duration-200 ${
                    isActive
                      ? 'text-white'
                      : 'text-white/60 group-hover:text-white'
                  }`}
                >
                  {item.label}
                </span>
              </>
            );

            // Live TV with no URL configured: render a passive button that does nothing
            if (item.isLiveTV && !item.href) {
              return (
                <button
                  key="live-tv-noop"
                  type="button"
                  className="flex-1 flex flex-col items-center justify-center py-2.5 px-1 relative group transition-colors duration-200 cursor-default"
                  aria-label="Live TV"
                >
                  {innerContent}
                </button>
              );
            }

            if (isExternal) {
              return (
                <a
                  key={`${item.label}-${item.href}`}
                  href={targetHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 flex flex-col items-center justify-center py-2.5 px-1 relative group transition-colors duration-200"
                >
                  {innerContent}
                </a>
              );
            }

            return (
              <Link
                key={item.href}
                href={targetHref}
                className="flex-1 flex flex-col items-center justify-center py-2.5 px-1 relative group transition-colors duration-200"
              >
                {innerContent}
              </Link>
            );
          })}
        </div>
      </nav>
  );
}
