# the feeder device

notes on how the hardware behaves, from the time we spent with the vendor and from running one at home for a few months.

## what it is

a countertop hopper with a motor and a scale under the bowl. it holds about two kilos of dry food and drops it in portions measured in grams. it talks to our server over wifi and has one small status light. there is no screen on it and nobody touches it except to refill it.

## how it talks to us

the device is not online all the time. to save battery it sleeps, and it only wakes up for ten minutes at the top of every hour. during that window it checks in, picks up whatever we have queued for it, reports the feeds it did since last time and goes back to sleep. outside that window anything we send just waits on our side. so when someone presses feed now at quarter past, the food does not drop at quarter past. the app should not pretend otherwise.

we usually show the device as online when it checked in on its last wake. if it misses a wake (wifi down, unplugged, empty battery) we flip it to offline and feed now gets refused.

## commands

a command is "drop 20 g" or "here is the new schedule". the device keeps a tiny inbox and it only has room for one pending command. if we send a second one before it wakes, the new one replaces the old one and the first is simply gone. there is no error and no acknowledgement for the one that got dropped. two people pressing feed now in the same hour is the case we see most.

## schedules and time

once the device has a schedule it runs it on its own, even through a sleep, because the motor has its own little timer. that timer is not great. the clock drifts, up to about two minutes a day, and it resyncs with our server each time it wakes. in practice a scheduled feed can land a minute or two off the time on the screen, and the feed it reports back carries the device's own time, not ours.

## refills and the scale

the scale weighs what is left in the bowl after each feed. we do not use that number yet. refills are manual, the status light blinks when the hopper is low.
