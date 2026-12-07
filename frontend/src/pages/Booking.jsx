import { useState, useEffect, useCallback, useRef } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import toast from 'react-hot-toast'
import { format, addDays } from 'date-fns'
import { useLanguage } from '../i18n/LanguageContext'
import { TURNSTILE_SITE_KEY } from '../config/turnstile'

const TURNSTILE_SCRIPT_ID = 'cf-turnstile-script'

// Slots are generated in Africa/Tunis. Format them there explicitly so the
// displayed hour is correct even if the visitor's browser uses another zone.
const slotTimeFormatter = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Africa/Tunis',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
const formatSlotTime = (value) => slotTimeFormatter.format(new Date(value))

export default function Booking() {
  const { user, profile } = useAuth()
  const { t, formatPrice, dateLocale } = useLanguage()
  const [step, setStep] = useState(1)
  const [services, setServices] = useState([])
  const [barbers, setBarbers] = useState([])
  const [selectedService, setSelectedService] = useState(null)
  const [selectedBarber, setSelectedBarber] = useState(null)
  const [selectedDate, setSelectedDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [availableSlots, setAvailableSlots] = useState([])
  const [loadingSlots, setLoadingSlots] = useState(false)
  const [selectedSlot, setSelectedSlot] = useState(null)
  const [guestName, setGuestName] = useState('')
  const [guestPhone, setGuestPhone] = useState('')
  const [customerEmail, setCustomerEmail] = useState('')
  const [notes, setNotes] = useState('')
  const [loading, setLoading] = useState(false)
  const [shopSettings, setShopSettings] = useState(null)
  const [bookingDone, setBookingDone] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState('')
  const turnstileTokenRef = useRef('')
  const turnstileWidgetIdRef = useRef(null)
  const turnstileContainerRef = useRef(null)

  const resetTurnstile = useCallback(() => {
    turnstileTokenRef.current = ''
    setTurnstileToken('')

    const widgetId = turnstileWidgetIdRef.current
    if (widgetId !== null && window.turnstile) {
      try {
        window.turnstile.reset(widgetId)
      } catch (error) {
        console.error('Error resetting Turnstile:', error)
      }
    }
  }, [])

  useEffect(() => {
    fetchData()
  }, [])

  useEffect(() => {
    if (user?.email) setCustomerEmail(user.email)
  }, [user])

  // Turnstile is only needed on the final confirm step. Load the script once,
  // then render an explicit widget when that step is shown.
  useEffect(() => {
    if (step !== 5 || bookingDone) return undefined

    let cancelled = false
    let script = document.getElementById(TURNSTILE_SCRIPT_ID)

    const renderWidget = () => {
      if (
        cancelled ||
        !window.turnstile ||
        !turnstileContainerRef.current ||
        turnstileWidgetIdRef.current !== null
      ) {
        return
      }

      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: 'dark',
        callback: (token) => {
          turnstileTokenRef.current = token
          setTurnstileToken(token)
        },
        'expired-callback': resetTurnstile,
        'error-callback': resetTurnstile,
      })
    }

    if (window.turnstile) {
      renderWidget()
    } else if (script) {
      script.addEventListener('load', renderWidget)
    } else {
      script = document.createElement('script')
      script.id = TURNSTILE_SCRIPT_ID
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.async = true
      script.defer = true
      script.addEventListener('load', renderWidget)
      document.head.appendChild(script)
    }

    return () => {
      cancelled = true
      if (script) script.removeEventListener('load', renderWidget)
      turnstileWidgetIdRef.current = null
      turnstileTokenRef.current = ''
      setTurnstileToken('')
    }
  }, [step, bookingDone, resetTurnstile])

  const fetchData = async () => {
    const [servicesRes, barbersRes, settingsRes] = await Promise.all([
      supabase.from('services').select('*').eq('is_active', true).order('sort_order'),
      supabase.from('barbers').select('*').eq('is_active', true).order('sort_order'),
      supabase.from('shop_settings').select('*').single()
    ])
    if (servicesRes.data) setServices(servicesRes.data)
    if (barbersRes.data) setBarbers(barbersRes.data)
    if (settingsRes.data) setShopSettings(settingsRes.data)
  }

  const fetchSlotsForDate = async (date, service = selectedService, barber = selectedBarber) => {
    if (!service) return []
    const { data, error } = await supabase.rpc('get_available_slots', {
      p_barber_id: barber?.id || null,
      p_service_id: service.id,
      p_date: date
    })
    if (error) throw error

    // Next slot starts after the selected service duration from now
    // (e.g. 40-min service booked now -> next slot 40 min from now).
    const durationMinutes = Number(service?.duration_minutes || 30)
    const earliest = Date.now() + durationMinutes * 60 * 1000
    return (data || []).filter((slot) => new Date(slot.slot_start).getTime() >= earliest)
  }

  // Start on a day that actually has hours instead of today when the minimum
  // notice has already passed or the shop is closed.
  const findBookableDate = async (service, barber) => {
    const candidateDates = Array.from({ length: 16 }, (_, i) =>
      format(addDays(new Date(), i), 'yyyy-MM-dd')
    )

    for (const date of candidateDates) {
      try {
        const slots = await fetchSlotsForDate(date, service, barber)
        if (slots.length > 0) return { date, slots }
      } catch (error) {
        console.error('Error fetching slots:', error)
        toast.error(t('booking.slotsError'))
        break
      }
    }

    return { date: candidateDates[0], slots: [] }
  }

  const handleServiceSelect = async (service) => {
    setSelectedService(service)
    setSelectedSlot(null)
    setLoadingSlots(true)
    const { date, slots } = await findBookableDate(service, selectedBarber)
    setSelectedDate(date)
    setAvailableSlots(slots)
    setLoadingSlots(false)
  }

  const handleBarberSelect = async (barber) => {
    setSelectedBarber(barber)
    setSelectedSlot(null)
    if (!selectedService) return

    setLoadingSlots(true)
    const { date, slots } = await findBookableDate(selectedService, barber)
    setSelectedDate(date)
    setAvailableSlots(slots)
    setLoadingSlots(false)
  }

  const handleDateSelect = async (date) => {
    setSelectedDate(date)
    setSelectedSlot(null)
    if (!selectedService) return

    setLoadingSlots(true)
    try {
      const slots = await fetchSlotsForDate(date, selectedService, selectedBarber)
      setAvailableSlots(slots)
    } catch (error) {
      console.error('Error fetching slots:', error)
      toast.error(t('booking.slotsError'))
      setAvailableSlots([])
    } finally {
      setLoadingSlots(false)
    }
  }

  const handleBooking = async () => {
    if (!selectedSlot) return
    
    setLoading(true)
    try {
      const token = turnstileTokenRef.current
      if (!token) {
        toast.error(t('booking.captchaRequired'))
        resetTurnstile()
        return
      }

      let verification
      try {
        const { data, error } = await supabase.functions.invoke('verify-turnstile', {
          body: { token }
        })
        if (error) throw error
        verification = data
      } catch (error) {
        console.error('Turnstile verification failed:', error)
        resetTurnstile()
        toast.error(t('booking.captchaFailed'))
        return
      }

      if (!verification?.success) {
        resetTurnstile()
        toast.error(t('booking.captchaFailed'))
        return
      }

      const { data, error } = await supabase.rpc('create_booking', {
        p_barber_id: selectedSlot.barber_id,
        p_service_id: selectedService.id,
        p_starts_at: selectedSlot.slot_start,
        p_guest_name: user ? null : guestName,
        p_guest_phone: user ? null : guestPhone,
        p_notes: notes || null,
        p_customer_email: customerEmail.trim()
      })
      
      if (error) throw error
      
      toast.success(t('booking.success'))
      setBookingDone(true)
    } catch (error) {
      resetTurnstile()
      toast.error(error.message)
    } finally {
      setLoading(false)
    }
  }

  const canProceed = () => {
    if (step === 1) return selectedService
    if (step === 2) return true // barber optional (any available)
    if (step === 3) return selectedDate
    if (step === 4) return selectedSlot
    if (step === 5) {
      return Boolean(customerEmail.trim()) &&
        (user || (guestName.trim() && guestPhone.trim())) &&
        Boolean(turnstileToken)
    }
    return false
  }

  const dates = []
  for (let i = 0; i < (shopSettings?.max_days_ahead || 30); i++) {
    dates.push(format(addDays(new Date(), i), 'yyyy-MM-dd'))
  }

  const startAnother = () => {
    setBookingDone(false)
    setStep(1)
    setSelectedService(null)
    setSelectedBarber(null)
    setSelectedSlot(null)
    setAvailableSlots([])
    setLoadingSlots(false)
    setGuestName('')
    setGuestPhone('')
    setNotes('')
    setCustomerEmail(user?.email || '')
    turnstileTokenRef.current = ''
    turnstileWidgetIdRef.current = null
    setTurnstileToken('')
  }

  // Guests do not have an account, so show a confirmation instead of the
  // login-protected "My Bookings" page.
  if (bookingDone) {
    return (
      <div className="min-h-screen flex items-center justify-center py-8 px-4">
        <div className="card max-w-xl w-full text-center">
          <h1 className="text-3xl font-bold text-gold-500 mb-4">{t('booking.doneTitle')}</h1>
          <p className="text-gray-300 mb-2">{t('booking.doneText')}</p>
          <p className="text-white font-semibold mb-8">{customerEmail}</p>
          <div className="flex flex-wrap justify-center gap-3">
            <button onClick={startAnother} className="btn-primary">{t('booking.another')}</button>
            <a href="/" className="btn-secondary">{t('nav.home')}</a>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen py-8 px-4">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-3xl font-bold text-white mb-8 text-center">{t('booking.title')}</h1>
        
        {/* Progress Steps */}
        <div className="flex justify-between mb-8">
          {[1,2,3,4,5].map((s) => (
            <div key={s} className={`flex-1 text-center ${s < step ? 'text-gold-500' : s === step ? 'text-white' : 'text-gray-600'}`}>
              <div className={`w-8 h-8 rounded-full mx-auto mb-2 flex items-center justify-center ${s < step ? 'bg-gold-500 text-black' : s === step ? 'bg-gold-500 text-black' : 'bg-gray-700'}`}>
                {s}
              </div>
              <span className="text-sm">
                {s === 1 && t('booking.step.service')}
                {s === 2 && t('booking.step.barber')}
                {s === 3 && t('booking.step.date')}
                {s === 4 && t('booking.step.time')}
                {s === 5 && t('booking.step.confirm')}
              </span>
            </div>
          ))}
        </div>

        <div className="card">
          {/* Step 1: Select Service */}
          {step === 1 && (
            <div>
              <h2 className="text-xl font-semibold mb-4">{t('booking.selectService')}</h2>
              <div className="space-y-3">
                {services.map((service) => (
                  <div
                    key={service.id}
                    onClick={() => handleServiceSelect(service)}
                    className={`p-4 border rounded cursor-pointer transition-colors ${
                      selectedService?.id === service.id 
                        ? 'border-gold-500 bg-dark-700' 
                        : 'border-gray-600 hover:border-gold-400'
                    }`}
                  >
                    <div className="flex justify-between">
                      <div>
                        <h3 className="font-semibold text-white">{service.name}</h3>
                        <p className="text-gray-400 text-sm">{service.description}</p>
                        <p className="text-gold-500 text-sm mt-1">{service.duration_minutes} {t('home.min')}</p>
                      </div>
                      <div className="text-gold-500 font-bold">
                        {formatPrice(service.price)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Step 2: Select Barber */}
          {step === 2 && (
            <div>
              <h2 className="text-xl font-semibold mb-4">{t('booking.selectBarber')}</h2>
              <div className="space-y-3">
                <div
                  onClick={() => handleBarberSelect(null)}
                  className={`p-4 border rounded cursor-pointer transition-colors ${
                    selectedBarber === null 
                      ? 'border-gold-500 bg-dark-700' 
                      : 'border-gray-600 hover:border-gold-400'
                  }`}
                >
                  <h3 className="font-semibold text-white">{t('booking.anyBarber')}</h3>
                  <p className="text-gray-400 text-sm">{t('booking.anyBarberDesc')}</p>
                </div>
                {barbers.map((barber) => (
                  <div
                    key={barber.id}
                    onClick={() => handleBarberSelect(barber)}
                    className={`p-4 border rounded cursor-pointer transition-colors ${
                      selectedBarber?.id === barber.id 
                        ? 'border-gold-500 bg-dark-700' 
                        : 'border-gray-600 hover:border-gold-400'
                    }`}
                  >
                    <h3 className="font-semibold text-white">{barber.display_name}</h3>
                    <p className="text-gray-400 text-sm">{barber.bio}</p>
                    {barber.specialties && (
                      <div className="flex flex-wrap gap-1 mt-2">
                        {barber.specialties.map((s, idx) => (
                          <span key={idx} className="bg-dark-600 text-gold-500 px-2 py-1 rounded text-xs">
                            {s}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Step 3: Select Date */}
          {step === 3 && (
            <div>
              <h2 className="text-xl font-semibold mb-4">{t('booking.selectDate')}</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {dates.slice(0, 16).map((date) => (
                  <button
                    key={date}
                    onClick={() => handleDateSelect(date)}
                    className={`p-3 border rounded text-center transition-colors ${
                      selectedDate === date
                        ? 'border-gold-500 bg-gold-500 text-black'
                        : 'border-gray-600 hover:border-gold-400 text-white'
                    }`}
                  >
                    <div className="font-semibold">{format(new Date(date + 'T00:00:00'), 'EEE', { locale: dateLocale })}</div>
                    <div className="text-sm">{format(new Date(date + 'T00:00:00'), t('fmt.dayMonth'), { locale: dateLocale })}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Step 4: Select Time */}
          {step === 4 && (
            <div>
              <h2 className="text-xl font-semibold mb-4">{t('booking.selectTime')}</h2>
              {loadingSlots ? (
                <p className="text-gray-400 text-center py-8">{t('booking.loadingSlots')}</p>
              ) : availableSlots.length === 0 ? (
                <p className="text-gray-400 text-center py-8">{t('booking.noSlots')}</p>
              ) : (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {availableSlots.map((slot, idx) => (
                    <button
                      key={idx}
                      onClick={() => setSelectedSlot(slot)}
                      className={`p-3 border rounded text-center transition-colors ${
                        selectedSlot === slot
                          ? 'border-gold-500 bg-gold-500 text-black'
                          : 'border-gray-600 hover:border-gold-400 text-white'
                      }`}
                    >
                      <div className="font-semibold">
                        {formatSlotTime(slot.slot_start)}
                      </div>
                      {selectedBarber === null && (
                        <div className="text-xs opacity-75">{slot.barber_name}</div>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Step 5: Confirm */}
          {step === 5 && (
            <div>
              <h2 className="text-xl font-semibold mb-4">{t('booking.confirmTitle')}</h2>
              <div className="space-y-4 mb-6">
                <div className="bg-dark-700 p-4 rounded">
                  <h3 className="font-semibold text-gold-500 mb-2">{t('booking.details')}</h3>
                  <p className="text-white"><span className="text-gray-400">{t('booking.service')}</span> {selectedService?.name}</p>
                  <p className="text-white"><span className="text-gray-400">{t('booking.barber')}</span> {selectedSlot?.barber_name || selectedBarber?.display_name}</p>
                  <p className="text-white"><span className="text-gray-400">{t('booking.date')}</span> {format(new Date(selectedDate + 'T00:00:00'), t('fmt.longDate'), { locale: dateLocale })}</p>
                  <p className="text-white"><span className="text-gray-400">{t('booking.time')}</span> {formatSlotTime(selectedSlot?.slot_start)}</p>
                  <p className="text-white"><span className="text-gray-400">{t('booking.price')}</span> {formatPrice(selectedSlot?.slot_price ?? selectedService?.price)}</p>
                </div>

                {!user && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-sm font-medium text-gray-300 mb-1">{t('booking.fullName')}</label>
                      <input
                        type="text"
                        className="input w-full"
                        value={guestName}
                        onChange={(e) => setGuestName(e.target.value)}
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-300 mb-1">{t('booking.phone')}</label>
                      <input
                        type="tel"
                        className="input w-full"
                        value={guestPhone}
                        onChange={(e) => setGuestPhone(e.target.value)}
                        required
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">{t('booking.email')}</label>
                  <input
                    type="email"
                    className="input w-full"
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                  <p className="text-gray-500 text-xs mt-1">{t('booking.emailHint')}</p>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">{t('booking.notes')}</label>
                  <textarea
                    className="input w-full"
                    rows="3"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </div>

                <div>
                  <div ref={turnstileContainerRef} className="min-h-[65px]" />
                  {!turnstileToken && (
                    <p className="text-gray-500 text-xs mt-1">{t('booking.captchaHint')}</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Navigation */}
          <div className="flex justify-between mt-6">
            <button
              onClick={() => setStep(step - 1)}
              disabled={step === 1}
              className="btn-secondary disabled:opacity-50"
            >
              {t('booking.back')}
            </button>
            {step < 5 ? (
              <button
                onClick={() => setStep(step + 1)}
                disabled={!canProceed()}
                className="btn-primary disabled:opacity-50"
              >
                {t('booking.next')}
              </button>
            ) : (
              <button
                onClick={handleBooking}
                disabled={!canProceed() || loading}
                className="btn-primary disabled:opacity-50"
              >
                {loading ? t('booking.booking') : t('booking.confirmBtn')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
