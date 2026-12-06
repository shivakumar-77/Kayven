import BottomNav from '@/components/BottomNav'
import PageHeader from '@/components/PageHeader'
import { addOnCadenceLabel, formatAddOnPrice, INDIA_ADD_ONS, type AddOnCategory } from '@/lib/billing/add-ons'
import '@/app/app-experience.css'

const CATEGORY_LABELS: Record<AddOnCategory, string> = {
  coaching: 'Personal coaching',
  programs: 'Specialised programs',
  health_services: 'Health services',
}

const CATEGORY_ORDER: AddOnCategory[] = ['coaching', 'programs', 'health_services']

export default function AddOnsPage() {
  return (
    <main className="kayven-addons-page">
      <PageHeader title="Optional services" href="/subscription" />
      <div className="kayven-addons-content">
        <header className="kayven-addons-heading">
          <span>PERSONALIZE YOUR PLAN</span>
          <h1>Care that goes further.</h1>
          <p>Optional services are separate from your Kayven membership.</p>
        </header>

        <div className="kayven-addons-regional-note">India pricing · INR · Applicable taxes extra</div>

        {CATEGORY_ORDER.map(category => {
          const offers = INDIA_ADD_ONS.filter(offer => offer.category === category)
          return (
            <section key={category} className="kayven-addons-category" aria-labelledby={`addons-${category}`}>
              <h2 id={`addons-${category}`}>{CATEGORY_LABELS[category]}</h2>
              <div className="kayven-addons-grid">
                {offers.map(offer => (
                  <article key={offer.id} className="kayven-addon-card">
                    <span className="kayven-addon-card__icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                        {category === 'coaching'
                          ? <><circle cx="12" cy="8" r="3.3" /><path d="M5.5 20v-1.6a6.5 6.5 0 0 1 13 0V20" /></>
                          : category === 'programs'
                            ? <><path d="M12 3.5 14 9l5.5 2-5.5 2-2 5.5-2-5.5-5.5-2L10 9l2-5.5Z" /><path d="m19 16 .7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16Z" /></>
                            : <><path d="M4 12h4l2.5-6 3.5 12 2.5-6H20" /></>}
                      </svg>
                    </span>
                    <div className="kayven-addon-card__body">
                      <h3>{offer.name}</h3>
                      {offer.markerLabel && <p>{offer.markerLabel}</p>}
                      <div className="kayven-addon-card__price">
                        <strong>{formatAddOnPrice(offer.priceInr)}</strong>
                        <span>{addOnCadenceLabel(offer.cadence)}</span>
                      </div>
                    </div>
                    <span className="kayven-addon-card__availability">Availability to be confirmed</span>
                  </article>
                ))}
              </div>
            </section>
          )
        })}

        <aside className="kayven-addons-disclosure">
          <strong>Before you choose</strong>
          <p>These services are not currently available to purchase through Kayven. Availability and fulfilment details will be confirmed before checkout is offered.</p>
          <p>GLP-1 medication is billed separately by a licensed partner. Kayven does not independently prescribe or dispense medication.</p>
        </aside>
      </div>
      <BottomNav />
    </main>
  )
}
