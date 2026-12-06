'use client'

import { useState } from 'react'
import Link from 'next/link'
import { addOnCadenceLabel, formatAddOnPrice, INDIA_ADD_ONS } from '@/lib/billing/add-ons'
import { APPROVED_SUBSCRIPTION_PRICES } from '@/lib/billing/pricing'
import './showcase.css'

type IconName =
  | 'activity'
  | 'arrow'
  | 'bell'
  | 'check'
  | 'chevron'
  | 'droplet'
  | 'food'
  | 'heart'
  | 'home'
  | 'plus'
  | 'sparkle'
  | 'steps'
  | 'timer'
  | 'workout'

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    activity: <><path d="M3 12h4l3-8 4 16 3-8h4" /></>,
    arrow: <><path d="M7 17 17 7M7 7h10v10" /></>,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    chevron: <path d="m9 18 6-6-6-6" />,
    droplet: <><path d="M12 3.5S5.5 11 5.5 15.5a6.5 6.5 0 0 0 13 0C18.5 11 12 3.5 12 3.5Z" /><path d="M9 16a3 3 0 0 0 3 3" /></>,
    food: <><path d="M7 3v7M4.5 3v4a2.5 2.5 0 0 0 5 0V3M7 10v11" /><path d="M16 3v18M16 3c2.2 1.6 3.5 4 3.5 7H16" /></>,
    heart: <path d="M20.8 8.8c0 5.2-8.8 11-8.8 11s-8.8-5.8-8.8-11a4.8 4.8 0 0 1 8.8-2.6 4.8 4.8 0 0 1 8.8 2.6Z" />,
    home: <><path d="m3 10 9-7 9 7" /><path d="M5 9v11h14V9M9 20v-6h6v6" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    sparkle: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" /></>,
    steps: <><path d="M7.5 3.5c1.7 0 2.8 2.7 2.8 5.3s-1 4.2-2.8 4.2S4 10.4 4 7.8s1.8-4.3 3.5-4.3ZM16.5 10c1.7 0 3.5 1.7 3.5 4.3s-1.7 5.2-3.5 5.2-2.8-1.6-2.8-4.2 1.1-5.3 2.8-5.3Z" /></>,
    timer: <><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 1.5M9 2h6M12 2v3" /></>,
    workout: <><path d="M6 8v8M3.5 10v4M18 8v8m2.5-6v4M6 12h12" /></>,
  }

  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  )
}

function StatusBar() {
  return (
    <div className="showcase-status" aria-label="9:41, cellular, Wi-Fi and battery">
      <span>9:41</span>
      <span className="showcase-island" aria-hidden="true" />
      <span className="showcase-status__signals" aria-hidden="true"><i /><i /><i /><b /></span>
    </div>
  )
}

function PhoneFrame({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <article className="showcase-device" aria-label={`${label} app screen`}>
      <div className="showcase-device__screen">
        <StatusBar />
        {children}
        <span className="showcase-home-indicator" aria-hidden="true" />
      </div>
    </article>
  )
}

function BottomBar({ selected }: { selected: 'home' | 'nutrition' | 'workout' | 'plans' }) {
  const tabs: { label: string; icon: IconName; id: typeof selected | 'add' }[] = [
    { label: 'Home', icon: 'home', id: 'home' },
    { label: 'Nutrition', icon: 'food', id: 'nutrition' },
    { label: 'Add', icon: 'plus', id: 'add' },
    { label: 'Workout', icon: 'workout', id: 'workout' },
    { label: 'Plans', icon: 'heart', id: 'plans' },
  ]

  return (
    <nav className="showcase-tabbar" aria-label="App navigation">
      {tabs.map(tab => (
        <div key={tab.id} className={`showcase-tab${tab.id === selected ? ' is-selected' : ''}${tab.id === 'add' ? ' is-add' : ''}`} aria-current={tab.id === selected ? 'page' : undefined}>
          <span className="showcase-tab__icon"><Icon name={tab.icon} size={tab.id === 'add' ? 21 : 18} /></span>
          <span>{tab.label}</span>
        </div>
      ))}
    </nav>
  )
}

function HomeScreen() {
  return (
    <PhoneFrame label="Home">
      <div className="showcase-screen showcase-screen--home">
        <header className="showcase-topline">
          <div className="showcase-brand"><span className="showcase-brand__mark">k</span><span>KAYVEN</span></div>
          <button type="button" className="showcase-icon-button" aria-label="Notifications"><Icon name="bell" /></button>
        </header>
        <div className="showcase-greeting">
          <span className="showcase-eyebrow">THURSDAY, JUNE 12</span>
          <h2>Good morning,<br /><em>Aria.</em></h2>
          <p>Your day, in good balance.</p>
        </div>
        <section className="showcase-card showcase-calorie-card" aria-label="Daily calorie progress">
          <div className="showcase-card-heading"><span>DAILY NUTRITION</span><span className="showcase-live-dot">TODAY</span></div>
          <div className="showcase-calorie-row">
            <div className="showcase-calorie-ring"><div><strong>1,284</strong><small>of 1,850 kcal</small></div></div>
            <div className="showcase-calorie-note"><span className="showcase-note-icon"><Icon name="sparkle" size={15} /></span><span><b>566 kcal</b><small>left for today</small></span></div>
          </div>
          <div className="showcase-macros">
            <Macro label="Protein" value="82" goal="120 g" percent={68} color="protein" />
            <Macro label="Carbs" value="146" goal="210 g" percent={70} color="carbs" />
            <Macro label="Fats" value="42" goal="65 g" percent={65} color="fats" />
          </div>
        </section>
        <div className="showcase-section-title"><h3>Your rhythm</h3><span>Today <Icon name="chevron" size={14} /></span></div>
        <div className="showcase-home-stats">
          <section className="showcase-card showcase-water-card">
            <div className="showcase-stat-icon water"><Icon name="droplet" size={17} /></div>
            <span className="showcase-card-heading">WATER</span>
            <strong>1.4 <small>/ 2.5 L</small></strong>
            <div className="showcase-water-glasses" aria-label="4 of 7 glasses">
              {Array.from({ length: 7 }, (_, i) => <i key={i} className={i < 4 ? 'is-full' : ''} />)}
            </div>
            <span className="showcase-tiny-copy">4 of 7 glasses</span>
          </section>
          <section className="showcase-card showcase-steps-card">
            <div className="showcase-stat-icon steps"><Icon name="steps" size={17} /></div>
            <span className="showcase-card-heading">MOVEMENT</span>
            <strong>6,248 <small>steps</small></strong>
            <div className="showcase-progress-track"><i style={{ width: '62%' }} /></div>
            <span className="showcase-tiny-copy">Goal: 10,000 steps</span>
          </section>
        </div>
        <section className="showcase-workout-summary">
          <span className="showcase-workout-symbol"><Icon name="workout" size={19} /></span>
          <span className="showcase-workout-copy"><b>Strength &amp; mobility</b><small>Upper body · 32 min</small></span>
          <span className="showcase-workout-complete"><Icon name="check" size={14} /></span>
        </section>
        <BottomBar selected="home" />
      </div>
    </PhoneFrame>
  )
}

function Macro({ label, value, goal, percent, color }: { label: string; value: string; goal: string; percent: number; color: string }) {
  return (
    <div className="showcase-macro">
      <div className="showcase-macro__label"><span><i className={`showcase-dot ${color}`} />{label}</span><small>{value}<em> / {goal}</em></small></div>
      <div className="showcase-progress-track"><i className={color} style={{ width: `${percent}%` }} /></div>
    </div>
  )
}

function NutritionScreen() {
  const meals = [
    { name: 'Breakfast', time: '8:15 AM', food: 'Avocado toast & eggs', detail: 'Sourdough · 2 eggs · greens', kcal: '420', icon: 'sun' },
    { name: 'Lunch', time: '12:40 PM', food: 'Harvest grain bowl', detail: 'Quinoa · chickpeas · tahini', kcal: '568', icon: 'mid' },
    { name: 'Dinner', time: 'Planned', food: 'Add your evening meal', detail: 'A balanced plate starts here', kcal: '—', icon: 'moon' },
    { name: 'Snacks', time: '1 logged', food: 'Greek yogurt & berries', detail: 'Afternoon snack', kcal: '186', icon: 'snack' },
  ]

  return (
    <PhoneFrame label="Nutrition">
      <div className="showcase-screen showcase-screen--nutrition">
        <header className="showcase-topline">
          <div><span className="showcase-eyebrow">THURSDAY, JUNE 12</span><h2 className="showcase-page-title">Nutrition</h2></div>
          <button type="button" className="showcase-date-button">Today <Icon name="chevron" size={13} /></button>
        </header>
        <section className="showcase-nutrition-overview">
          <div className="showcase-nutrition-overview__head"><span>DAILY INTAKE</span><span><b>1,284</b> <i>/ 1,850 kcal</i></span></div>
          <div className="showcase-nutrition-track"><i /></div>
          <div className="showcase-nutrition-macros">
            <div><span className="showcase-dot protein" /><b>82g</b><small>Protein</small></div>
            <div><span className="showcase-dot carbs" /><b>146g</b><small>Carbs</small></div>
            <div><span className="showcase-dot fats" /><b>42g</b><small>Fat</small></div>
            <div><span className="showcase-dot fiber" /><b>18g</b><small>Fiber</small></div>
          </div>
        </section>
        <button type="button" className="showcase-scan-button">
          <span className="showcase-scan-icon"><Icon name="sparkle" size={20} /></span>
          <span><b>Scan a meal with AI</b><small>Get nutrition from a quick photo</small></span>
          <span className="showcase-scan-arrow"><Icon name="arrow" size={17} /></span>
        </button>
        <div className="showcase-section-title showcase-meals-title"><h3>Today’s meals</h3><span>1,174 kcal</span></div>
        <div className="showcase-meal-list">
          {meals.map(meal => (
            <section key={meal.name} className={`showcase-meal${meal.name === 'Dinner' ? ' is-empty' : ''}`}>
              <span className={`showcase-meal-mark ${meal.icon}`}><Icon name={meal.icon === 'snack' ? 'sparkle' : meal.icon === 'moon' ? 'heart' : 'food'} size={16} /></span>
              <span className="showcase-meal-info"><b>{meal.name}<small>{meal.time}</small></b><em>{meal.food}</em><small>{meal.detail}</small></span>
              <span className="showcase-meal-kcal">{meal.kcal}<small>{meal.kcal === '—' ? '' : 'kcal'}</small></span>
            </section>
          ))}
        </div>
        <section className="showcase-water-strip">
          <span className="showcase-water-icon"><Icon name="droplet" size={17} /></span>
          <span><b>Water</b><small>1.4 of 2.5 L</small></span>
          <div className="showcase-water-mini"><i /><i /><i /><i /><i /></div>
          <button type="button" aria-label="Add a glass of water" className="showcase-water-add"><Icon name="plus" size={16} /></button>
        </section>
        <BottomBar selected="nutrition" />
      </div>
    </PhoneFrame>
  )
}

function SubscriptionScreen() {
  const [yearly, setYearly] = useState(true)
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null)
  const plans = [
    {
      name: 'Pro',
      description: 'Your essential personalized health experience.',
      monthly: new Intl.NumberFormat('en-IN').format(APPROVED_SUBSCRIPTION_PRICES.pro.INR.monthly),
      yearly: new Intl.NumberFormat('en-IN').format(APPROVED_SUBSCRIPTION_PRICES.pro.INR.yearly),
      monthlyNumber: APPROVED_SUBSCRIPTION_PRICES.pro.INR.monthly,
      yearlyNumber: APPROVED_SUBSCRIPTION_PRICES.pro.INR.yearly,
      features: ['Personalized health tracking', 'Nutrition & progress insights', 'Meal planning'],
      featured: false,
    },
    {
      name: 'Pro AI',
      description: 'A more intelligent journey, powered by Kayven AI.',
      monthly: new Intl.NumberFormat('en-IN').format(APPROVED_SUBSCRIPTION_PRICES.pro_ai.INR.monthly),
      yearly: new Intl.NumberFormat('en-IN').format(APPROVED_SUBSCRIPTION_PRICES.pro_ai.INR.yearly),
      monthlyNumber: APPROVED_SUBSCRIPTION_PRICES.pro_ai.INR.monthly,
      yearlyNumber: APPROVED_SUBSCRIPTION_PRICES.pro_ai.INR.yearly,
      features: ['Everything in Pro', 'AI-powered health insights', 'Personalized AI guidance'],
      featured: true,
    },
  ]

  return (
    <PhoneFrame label="Subscriptions">
      <div className="showcase-screen showcase-screen--plans">
        <header className="showcase-topline">
          <span className="showcase-brand"><span className="showcase-brand__mark">k</span><span>KAYVEN</span></span>
          <button type="button" className="showcase-text-button">Restore</button>
        </header>
        <div className="showcase-plan-intro">
          <span className="showcase-eyebrow">MEMBERSHIP</span>
          <h2>Choose your<br /><em>Kayven plan.</em></h2>
          <p>Your health journey.<br />Your level of intelligence.</p>
        </div>
        <div className="showcase-billing-switch" role="group" aria-label="Billing period">
          <button type="button" aria-pressed={!yearly} className={!yearly ? 'is-active' : ''} onClick={() => setYearly(false)}>Monthly</button>
          <button type="button" aria-pressed={yearly} className={yearly ? 'is-active' : ''} onClick={() => setYearly(true)}>Yearly <span>Save up to 65%</span></button>
        </div>
        <div className="showcase-plans-list">
          {plans.map(plan => {
            const saving = plan.monthlyNumber * 12 - plan.yearlyNumber
            return (
              <section key={plan.name} className={`showcase-plan-card${plan.featured ? ' is-featured' : ''}`}>
                {plan.featured && <span className="showcase-recommended"><Icon name="sparkle" size={12} /> MOST INTELLIGENT</span>}
                <div className="showcase-plan-card__heading"><div><h3>{plan.name}</h3><p>{plan.description}</p></div><span className={plan.featured ? 'showcase-plan-badge ai' : 'showcase-plan-badge'}>{plan.featured ? 'AI' : 'PRO'}</span></div>
                <div className="showcase-plan-price"><strong>₹{yearly ? plan.yearly : plan.monthly}</strong><span> / {yearly ? 'year' : 'month'}</span></div>
                <div className="showcase-plan-billing">{yearly ? `₹${plan.yearly} charged yearly · Save ₹${new Intl.NumberFormat('en-IN').format(saving)}` : `₹${plan.monthly} charged monthly`}</div>
                <ul>{plan.features.map(feature => <li key={feature}><Icon name="check" size={13} />{feature}</li>)}</ul>
                <button
                  type="button"
                  aria-pressed={selectedPlan === plan.name}
                  onClick={() => setSelectedPlan(plan.name)}
                  className={`${plan.featured ? 'showcase-plan-cta is-primary' : 'showcase-plan-cta'}${selectedPlan === plan.name ? ' is-chosen' : ''}`}
                >
                  {selectedPlan === plan.name ? <><Icon name="check" size={13} /> {plan.name} selected</> : <>Choose {plan.name}<Icon name="chevron" size={14} /></>}
                </button>
              </section>
            )
          })}
        </div>
        <p className="showcase-plan-footnote">Yearly plans billed upfront · Applicable taxes at checkout</p>
      </div>
    </PhoneFrame>
  )
}

function AddonsScreen() {
  const addons = INDIA_ADD_ONS.map(offer => ({
    name: offer.name,
    type: offer.markerLabel?.toUpperCase() ?? (offer.category === 'coaching' ? 'PERSONAL COACHING' : offer.category === 'programs' ? 'MONTHLY PROGRAM' : 'HEALTH SERVICE'),
    price: formatAddOnPrice(offer.priceInr),
    cadence: offer.cadence === 'monthly' ? '/ month' : offer.cadence === 'three_months' ? '/ 3 months' : 'one-time',
    icon: (offer.category === 'coaching' ? (offer.id === 'workout-coach' ? 'workout' : 'heart') : offer.category === 'programs' ? 'activity' : 'sparkle') as IconName,
    featured: offer.id === 'all-in-one-coach',
  }))

  return (
    <PhoneFrame label="Add-on marketplace">
      <div className="showcase-screen showcase-screen--addons">
        <header className="showcase-topline">
          <div><span className="showcase-eyebrow">PERSONALIZE YOUR PLAN</span><h2 className="showcase-page-title">The extras</h2></div>
          <button type="button" className="showcase-icon-button" aria-label="Your add-ons"><Icon name="heart" /></button>
        </header>
        <p className="showcase-addons-intro">Expert care, when you need a little more.</p>
        <div className="showcase-addon-category"><span>COACHING</span><i /></div>
        <div className="showcase-addon-list">
          {addons.slice(0, 3).map(addon => <AddonRow key={addon.name} {...addon} />)}
        </div>
        <div className="showcase-addon-category"><span>SPECIALISED PROGRAM</span><i /></div>
        <div className="showcase-addon-list">
          {addons.slice(3, 4).map(addon => <AddonRow key={addon.name} {...addon} />)}
        </div>
        <div className="showcase-addon-category"><span>HEALTH SERVICES</span><i /></div>
        <div className="showcase-addon-list">
          {addons.slice(4).map(addon => <AddonRow key={addon.name} {...addon} />)}
        </div>
        <p className="showcase-clinical-note"><span>i</span><span>GLP-1 medication is billed separately by a licensed partner. Prices exclude applicable taxes.</span></p>
        <p className="showcase-addon-disclaimer">Optional add-ons are separate purchases, not included in your subscription.</p>
        <Link href="/subscription/add-ons" className="showcase-all-addons">Explore services <Icon name="arrow" size={14} /></Link>
      </div>
    </PhoneFrame>
  )
}

function AddonRow({ name, type, price, cadence, icon, featured = false }: { name: string; type: string; price: string; cadence: string; icon: IconName; featured?: boolean }) {
  return (
    <section className={`showcase-addon-row${featured ? ' is-featured' : ''}`}>
      <span className="showcase-addon-icon"><Icon name={icon} size={16} /></span>
      <span className="showcase-addon-info"><b>{name}</b><small>{type}</small></span>
      <span className="showcase-addon-price"><b>{price}</b><small>{cadence}</small></span>
    </section>
  )
}

export default function ShowcasePage() {
  return (
    <main className="showcase-page">
      <div className="showcase-page__header">
        <Link className="showcase-wordmark" href="/" aria-label="Kayven home"><span className="showcase-brand__mark">k</span>KAYVEN</Link>
        <span className="showcase-header-note">A MORE PERSONAL KIND OF WELLNESS</span>
      </div>
      <section className="showcase-presentation">
        <div className="showcase-presentation__intro">
          <div>
            <span className="showcase-eyebrow"><i /> PRODUCT EXPERIENCE · KAYVEN</span>
            <h1>Health, in a<br /><em>more human light.</em></h1>
          </div>
          <p>One considered experience for the small choices that add up to feeling well.</p>
        </div>
        <div className="showcase-device-grid">
          <div className="showcase-device-wrap"><span className="showcase-screen-label">01 <i /> YOUR DAILY PICTURE</span><HomeScreen /></div>
          <div className="showcase-device-wrap"><span className="showcase-screen-label">02 <i /> NOURISH WITH INTENTION</span><NutritionScreen /></div>
          <div className="showcase-device-wrap"><span className="showcase-screen-label">03 <i /> MEMBERSHIP, MADE CLEAR</span><SubscriptionScreen /></div>
          <div className="showcase-device-wrap"><span className="showcase-screen-label">04 <i /> CARE THAT GOES FURTHER</span><AddonsScreen /></div>
        </div>
        <footer className="showcase-footer"><span>BUILT AROUND YOU.</span><span>DESIGNED TO FEEL GOOD.</span><span>© KAYVEN</span></footer>
      </section>
    </main>
  )
}
