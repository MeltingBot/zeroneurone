import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Download, Map, Clock, Network, Search, Shield, ShieldCheck, Zap, Info, BookOpen, Github, Coffee, ExternalLink, Settings, ChevronRight, HardDrive, Lock, GraduationCap, Library, icons } from 'lucide-react';
import { Button, LanguageSwitcher } from '../common';
import { WelcomeBanner } from '../onboarding/WelcomeBanner';
import { usePlugins } from '../../plugins/usePlugins';
import { isPluginDisabled, disablePlugin, enablePlugin } from '../../plugins/pluginRegistry';
import { isPluginRequired } from '../../plugins/requiredPlugins';
import { useTutorialStore } from '../../stores/tutorialStore';
import type { HomeCardRegistration } from '../../types/plugins';
import { appPath } from '../../utils/basePath';
import { useThemeToggle } from '../common/useThemeToggle';
import { StorageMoveButton } from '../modals/StorageMoveModal';

interface LandingSectionProps {
  onNewDossier: () => void;
  onImport: () => void;
  /** The referentials (DataLakes shared by the dossiers): listed, made, imported again */
  onReferentials: () => void;
  onAbout: () => void;
  onStorage: () => void;
  onEncryption: () => void;
  isEncryptionEnabled: boolean;
  dossierCount: number;
  onViewDossiers: () => void;
  onTryExample: () => void;
}

const EXPANDED_KEY = 'zeroneurone:extensions-expanded';

export function LandingSection({
  onNewDossier,
  onImport,
  onReferentials,
  onAbout,
  onStorage,
  onEncryption,
  isEncryptionEnabled,
  dossierCount,
  onViewDossiers,
  onTryExample,
}: LandingSectionProps) {
  const { t } = useTranslation('pages');
  const { Icon: ThemeIcon, labelKey: themeLabelKey, toggle: toggleTheme } = useThemeToggle();
  const homePlugins = usePlugins('home:actions');
  const bannerPlugins = usePlugins('home:banner');
  // includeDisabled: show all cards, manage enabled/disabled in UI
  const allCards = usePlugins('home:card', { includeDisabled: true });

  const [extensionsExpanded, setExtensionsExpanded] = useState(() => {
    return localStorage.getItem(EXPANDED_KEY) !== '0';
  });

  const toggleExpanded = () => {
    setExtensionsExpanded((prev) => {
      const next = !prev;
      localStorage.setItem(EXPANDED_KEY, next ? '1' : '0');
      return next;
    });
  };

  const handleTogglePlugin = (id: string) => {
    if (isPluginDisabled(id)) {
      enablePlugin(id);
    } else {
      disablePlugin(id);
    }
  };

  const features = [
    { icon: Network, key: 'graph' },
    { icon: Map, key: 'map' },
    { icon: Clock, key: 'timeline' },
    { icon: Search, key: 'search' },
    { icon: Shield, key: 'local' },
    { icon: Zap, key: 'collab' },
  ];

  return (
    <div className="flex-1 overflow-y-auto" data-testid="landing-section">
      {/* Onboarding welcome banner (one-time, dismissible) */}
      <WelcomeBanner onTryExample={onTryExample} />

      {/* Plugin banners */}
      {bannerPlugins.map((Banner, i) => (
        <Banner key={i} />
      ))}

      {/* Hero Section */}
      <div className="max-w-4xl mx-auto px-6 py-12">
        <div className="flex flex-col items-center text-center mb-12">
          <img
            src={appPath('/logo.png')}
            alt="Zero Neurone"
            className="w-64 h-auto mb-6"
          />

          {/* Tagline */}
          <p className="text-lg text-text-secondary mb-2">
            {t('home.landing.subtitle')}
          </p>
          <p className="text-sm text-text-tertiary max-w-xl">
            {t('home.landing.description')}
          </p>

          {/* CTA Buttons */}
          <div className="flex items-center gap-3 mt-8">
            <Button variant="primary" size="md" onClick={onNewDossier} data-testid="new-dossier" data-tutorial="new-dossier">
              <Plus size={18} />
              {t('home.landing.startNew')}
            </Button>
            <Button variant="secondary" size="md" onClick={onImport} data-testid="import-button">
              <Download size={18} />
              {t('home.landing.importExisting')}
            </Button>
            <Button variant="secondary" size="md" onClick={onReferentials} data-testid="referentials-button">
              <Library size={18} />
              {t('home.referentials')}
            </Button>
          </div>

          {/* Existing dossiers link */}
          {dossierCount > 0 && (
            <button
              data-testid="view-dossiers-link"
              onClick={onViewDossiers}
              className="mt-4 text-sm text-accent hover:underline"
            >
              {t('home.landing.viewExisting', { count: dossierCount })}
            </button>
          )}
        </div>

        {/* Features Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-12">
          {features.map((feature) => (
            <div
              key={feature.key}
              className="p-4 bg-bg-secondary border border-border-default rounded"
            >
              <feature.icon size={20} className="text-text-secondary mb-2" />
              <h3 className="text-sm font-semibold text-text-primary mb-1">
                {t(`home.landing.features.${feature.key}.title`)}
              </h3>
              <p className="text-xs text-text-tertiary">
                {t(`home.landing.features.${feature.key}.description`)}
              </p>
            </div>
          ))}
        </div>

        {/* Plugin Cards — Accordion */}
        {allCards.length > 0 && (
          <div className="mb-12">
            <button
              onClick={toggleExpanded}
              className="flex items-center gap-1.5 text-sm font-semibold text-text-secondary mb-4 hover:text-text-primary"
            >
              <ChevronRight
                size={14}
                className={`transition-transform ${extensionsExpanded ? 'rotate-90' : ''}`}
              />
              {t('home.landing.extensions')}
              <span className="text-xs font-normal text-text-tertiary">({allCards.length})</span>
            </button>
            {extensionsExpanded && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {allCards.map((card: HomeCardRegistration) => {
                  const disabled = isPluginDisabled(card.id);
                  const IconComponent = (icons as Record<string, any>)[card.icon];
                  return (
                    <div
                      key={card.id}
                      className={`p-4 bg-bg-secondary border border-border-default rounded ${disabled ? 'opacity-40' : ''}`}
                    >
                      <div className="flex items-start gap-3">
                        {IconComponent && <IconComponent size={20} className="text-text-secondary shrink-0 mt-0.5" />}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <h3 className="text-sm font-semibold text-text-primary">{card.name}</h3>
                            {card.trust === 'trusted' && (
                              <span title={t('home.landing.verifiedPlugin')}>
                                <ShieldCheck size={13} className="text-accent shrink-0" />
                              </span>
                            )}
                            {card.version && (
                              <span className="text-[10px] text-text-tertiary">{card.version}</span>
                            )}
                            {isPluginRequired(card.id) ? (
                              <span className="ml-auto shrink-0 text-[10px] text-text-tertiary">{t('home.landing.requiredPlugin')}</span>
                            ) : (
                            <button
                              role="switch"
                              aria-checked={!disabled}
                              onClick={() => handleTogglePlugin(card.id)}
                              className="ml-auto shrink-0 relative w-7 h-4 rounded-full transition-colors"
                              style={{ backgroundColor: disabled ? 'var(--color-border-strong)' : 'var(--color-accent)' }}
                              title={disabled ? t('home.landing.enablePlugin') : t('home.landing.disablePlugin')}
                            >
                              <span
                                className="absolute top-0.5 left-0.5 w-3 h-3 bg-white rounded-full transition-transform"
                                style={{ transform: disabled ? 'translateX(0)' : 'translateX(12px)' }}
                              />
                            </button>
                            )}
                          </div>
                          <p className="text-xs text-text-tertiary mb-2">{card.description}</p>
                          {!disabled && card.features && card.features.length > 0 && (
                            <div className="flex flex-wrap gap-1 mb-2">
                              {card.features.map((f) => (
                                <span
                                  key={f}
                                  className="px-1.5 py-0.5 text-[10px] bg-bg-tertiary text-text-secondary rounded"
                                >
                                  {f}
                                </span>
                              ))}
                            </div>
                          )}
                          {!disabled && (
                            <div className="flex items-center gap-3">
                              {card.license && (
                                <span className="text-xs text-text-tertiary">
                                  {t('home.landing.extensionsLicense')}: {card.license}
                                </span>
                              )}
                              {card.docUrl && (
                                <a
                                  href={card.docUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary"
                                >
                                  <ExternalLink size={12} />
                                  Documentation
                                </a>
                              )}
                              {card.onConfigure && (
                                <button
                                  onClick={card.onConfigure}
                                  className="inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary"
                                >
                                  <Settings size={12} />
                                </button>
                              )}
                              {card.actions && card.actions.map((action) => {
                                const ActionIcon = (icons as Record<string, any>)[action.icon];
                                return (
                                  <button
                                    key={action.label}
                                    onClick={action.onClick}
                                    className="inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary"
                                    title={action.label}
                                  >
                                    {ActionIcon && <ActionIcon size={12} />}
                                    <span>{action.label}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Footer Links */}
        <div className="flex items-center justify-center gap-3 border-t border-border-default pt-6">
          {/* Plugin-provided actions */}
          {homePlugins.map((Plugin, i) => (
            <Plugin key={i} context="landing" />
          ))}
          <button
            onClick={onEncryption}
            data-testid="encryption-settings-button"
            className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
          >
            <Lock size={14} className={isEncryptionEnabled ? 'text-success' : undefined} />
            {t('home.encryption')}
          </button>
          <button
            onClick={onStorage}
            className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
          >
            <HardDrive size={14} />
            {t('home.storage')}
          </button>
          <StorageMoveButton footer />
          <button
            onClick={toggleTheme}
            className="inline-flex items-center text-text-tertiary hover:text-text-secondary transition-colors"
            title={t(`home.${themeLabelKey}`)}
          >
            <ThemeIcon size={14} />
          </button>
          <LanguageSwitcher size="sm" direction="up" />
          <button
            onClick={() => useTutorialStore.getState().start()}
            className="inline-flex items-center text-text-tertiary hover:text-text-secondary transition-colors"
            title={t('tutorial.start')}
          >
            <GraduationCap size={14} />
          </button>
          <button
            onClick={onAbout}
            className="inline-flex items-center text-text-tertiary hover:text-text-secondary transition-colors"
            title={t('home.about')}
          >
            <Info size={14} />
          </button>
          <a
            href="https://doc.zeroneurone.com"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center text-text-tertiary hover:text-text-secondary transition-colors"
            title={t('home.documentation')}
          >
            <BookOpen size={14} />
          </a>
          <a
            href="https://github.com/MeltingBot/zeroneurone"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center text-text-tertiary hover:text-text-secondary transition-colors"
            title="GitHub"
          >
            <Github size={14} />
          </a>
          <a
            href="https://ko-fi.com/yannpilpre"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center text-text-tertiary hover:text-text-secondary transition-colors"
            title="Ko-fi"
          >
            <Coffee size={14} />
          </a>
        </div>
      </div>
    </div>
  );
}
