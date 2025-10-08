export interface WebHookEvent {
	authorization_uid: string;
	delivery_method: string;
	delivery_target: string;
	is_delivered: boolean;
	meter_uid: string;
	ts: string;
	type: string;
	uid: string;
}

export interface Webhook {
	events: Array<WebHookEvent>;
}
